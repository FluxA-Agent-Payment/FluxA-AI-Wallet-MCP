"""Connect approved merchants to the UCP catalog and checkout bindings."""

import asyncio
import json
from contextlib import aclosing
from dataclasses import dataclass
from urllib.parse import quote, urlsplit
from uuid import UUID, uuid4

import httpx
from httpx_sse import EventSource
from pydantic import TypeAdapter, ValidationError
from ucp_sdk.models import (
    CatalogSearchRequest,
    CatalogSearchResponse,
    Checkout,
    JsonrpcSuccessResponse,
    ProfileBusinessSchema,
    Totals,
)

from .catalog import Currency, MCP_VERSION

UCP_VERSION = "2026-08-25"
SHOPPING = "dev.ucp.shopping"
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
REQUEST_TIMEOUT = 8.0
CHECKOUT_STATUS = TypeAdapter(Checkout.model_fields["status"].annotation)
CHECKOUT_TOTALS = TypeAdapter(Totals)
CHECKOUT_CURRENCY = TypeAdapter(Currency)
OBJECT_LIST = TypeAdapter(list[dict])


@dataclass(frozen=True)
class MerchantConfig:
    origin: str
    name: str
    api_origins: tuple[str, ...] = ()
    checkout_origins: tuple[str, ...] = ()


def _https_url(value: object) -> httpx.URL:
    try:
        if not isinstance(value, str) or any(
            c.isspace() or ord(c) < 32 or c in "\\#\x7f" for c in value
        ):
            raise ValueError
        parsed = urlsplit(value)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
                or "%" in parsed.netloc or parsed.port == 0):
            raise ValueError
        return httpx.URL(value)
    except (ValueError, httpx.InvalidURL):
        raise ValueError("Expected an absolute HTTPS merchant UCP URL.") from None


def _origin(url: httpx.URL) -> str:
    return f"https://{url.netloc.decode('ascii')}"


def _configured_origin(value: str) -> str:
    url = _https_url(value)
    if url.raw_path != b"/":
        raise ValueError("Merchant UCP configuration requires an HTTPS origin.")
    return _origin(url)


def _checkout_id(value: object) -> str:
    if (not isinstance(value, str) or not 1 <= len(value) <= 2048 or value in {".", ".."}
            or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in value)):
        raise ValueError("Invalid merchant checkout identifier.")
    return value


class _BoundedBody(httpx.AsyncByteStream):
    def __init__(self, response: httpx.Response):
        self.response = response

    async def __aiter__(self):
        size = 0
        async for chunk in self.response.aiter_bytes():
            size += len(chunk)
            if size > MAX_RESPONSE_BYTES:
                raise ValueError("Merchant UCP response exceeds its size limit.")
            yield chunk


async def _request(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    headers: dict | None = None,
    payload: dict | None = None,
    rpc_id: str | None = None,
) -> dict:
    try:
        async with asyncio.timeout(REQUEST_TIMEOUT):
            async with client.stream(method, url, headers=headers, json=payload) as response:
                response.raise_for_status()
                media_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                encoding = response.headers.get("Content-Encoding", "").strip().lower()
                if encoding not in {"", "identity"}:
                    raise ValueError("Merchant UCP returned an unsupported content encoding.")
                stream = _BoundedBody(response)
                if media_type == "text/event-stream" and rpc_id is not None:
                    events = EventSource(httpx.Response(
                        200, headers={"Content-Type": media_type}, stream=stream,
                    ))
                    async with aclosing(events.aiter_sse()) as messages:
                        async for event in messages:
                            document = event.json()
                            if isinstance(document, dict) and document.get("id") == rpc_id:
                                return document
                elif media_type == "application/json":
                    document = json.loads(b"".join([chunk async for chunk in stream]))
                    if isinstance(document, dict):
                        return document
    except (TimeoutError, httpx.TimeoutException):
        raise httpx.ReadTimeout("Merchant UCP request timed out.") from None
    except httpx.HTTPStatusError as exc:
        raise httpx.HTTPError(f"Merchant UCP returned HTTP {exc.response.status_code}.") from None
    except httpx.HTTPError:
        raise httpx.HTTPError("Merchant UCP request failed.") from None
    except (json.JSONDecodeError, UnicodeError, RecursionError):
        raise ValueError("Merchant UCP returned invalid JSON.") from None
    raise ValueError("Merchant UCP returned an unexpected response.")


class MerchantUCP:
    def __init__(self, config: MerchantConfig, agent_profile_url: str):
        self.config = config
        self._origin = _configured_origin(config.origin)
        self._api_origins = {self._origin, *map(_configured_origin, config.api_origins)}
        self._checkout_origins = {self._origin, *map(_configured_origin, config.checkout_origins)}
        self._agent_profile_url = str(_https_url(agent_profile_url))

    async def _binding(self, client: httpx.AsyncClient, capability: str) -> tuple[str, str]:
        document = await _request(client, "GET", f"{self._origin}/.well-known/ucp")
        metadata = document.get("ucp")
        if isinstance(metadata, dict) and metadata.get("version") != UCP_VERSION:
            versions = metadata.get("supported_versions")
            if not isinstance(versions, dict) or UCP_VERSION not in versions:
                raise ValueError("Merchant does not advertise the required UCP version.")
            versioned_profile = _https_url(versions[UCP_VERSION])
            if _origin(versioned_profile) not in self._api_origins:
                raise ValueError("Merchant advertised an unapproved UCP profile origin.")
            document = await _request(client, "GET", str(versioned_profile))
        try:
            profile = ProfileBusinessSchema.model_validate(document, strict=True).ucp
        except (ValidationError, RecursionError):
            raise ValueError("Merchant UCP profile is invalid.") from None
        enabled = (profile.capabilities or {}).get(capability, ())
        if profile.version != UCP_VERSION or not any(item.version == UCP_VERSION for item in enabled):
            raise ValueError("Merchant does not advertise the required UCP capability.")

        bindings = [
            service for service in profile.services.get(SHOPPING, ())
            if service.version == UCP_VERSION and service.transport in {"mcp", "rest"}
        ]
        for service in sorted(bindings, key=lambda binding: binding.transport != "mcp"):
            endpoint = _https_url(str(service.endpoint))
            if _origin(endpoint) not in self._api_origins:
                continue
            if service.transport == "rest" and (endpoint.query or "?" in str(endpoint)):
                raise ValueError("Merchant UCP REST endpoint must be a base URL.")
            return service.transport, str(endpoint)
        raise ValueError("Merchant does not advertise an approved UCP shopping endpoint.")

    async def _call(
        self,
        capability: str,
        tool: str,
        arguments: dict,
        method: str,
        path: str,
        request_id: str,
        *,
        mutation: bool = False,
        payload: dict | None = None,
    ) -> dict:
        async with httpx.AsyncClient(
            follow_redirects=False, timeout=REQUEST_TIMEOUT,
            headers={"Accept": "application/json", "Accept-Encoding": "identity"},
        ) as client:
            transport, endpoint = await self._binding(client, capability)
            if transport == "rest":
                headers = {
                    "UCP-Agent": f'profile="{self._agent_profile_url}"',
                    "Request-Id": request_id,
                }
                if mutation:
                    headers["Idempotency-Key"] = request_id
                return await _request(
                    client, method, endpoint.rstrip("/") + path, headers=headers, payload=payload,
                )

            meta = {"ucp-agent": {"profile": self._agent_profile_url}}
            if mutation:
                meta["idempotency-key"] = request_id
            request = {
                "jsonrpc": "2.0", "id": request_id, "method": "tools/call",
                "params": {
                    "name": tool,
                    "arguments": {"meta": meta, **arguments},
                    "_meta": {
                        "io.modelcontextprotocol/protocolVersion": MCP_VERSION,
                        "io.modelcontextprotocol/clientInfo": {"name": "FluxA Checkout", "version": "0.1.0"},
                        "io.modelcontextprotocol/clientCapabilities": {},
                    },
                },
            }
            reply = await _request(
                client, "POST", endpoint,
                headers={
                    "Accept": "application/json, text/event-stream",
                    "MCP-Protocol-Version": MCP_VERSION,
                    "Mcp-Method": "tools/call",
                    "Mcp-Name": tool,
                },
                payload=request, rpc_id=request_id,
            )
            try:
                envelope = JsonrpcSuccessResponse.model_validate(reply, strict=True)
            except (ValidationError, RecursionError):
                raise ValueError("Merchant UCP tool call failed.") from None
            result = envelope.result
            if (envelope.id != request_id or "error" in reply or not isinstance(result, dict)
                    or result.get("isError") or not isinstance(result.get("structuredContent"), dict)):
                raise ValueError("Merchant UCP tool call returned no usable result.")
            return result["structuredContent"]

    async def search(self, query: str, country: str, currency: str, limit: int) -> dict:
        try:
            payload = CatalogSearchRequest(
                query=query,
                context={"address_country": country, "currency": currency},
                pagination={"limit": limit},
            ).model_dump(exclude_unset=True, mode="json")
        except ValidationError:
            raise ValueError("Merchant UCP catalog search is invalid.") from None
        document = await self._call(
            f"{SHOPPING}.catalog.search", "search_catalog", {"catalog": payload},
            "POST", "/catalog/search", str(uuid4()), payload=payload,
        )
        try:
            result = CatalogSearchResponse.model_validate(document, strict=True)
        except (ValidationError, RecursionError):
            raise ValueError("Merchant UCP returned an invalid catalog result.") from None
        if result.ucp.version != UCP_VERSION:
            raise ValueError("Merchant UCP catalog response uses an unsupported version.")
        return document

    def _checkout_result(self, document: dict, checkout_ref: str | None) -> dict:
        if checkout_ref is not None and document.get("id") != checkout_ref:
            raise ValueError("Merchant UCP returned a different checkout.")
        _checkout_id(document.get("id"))
        metadata = document.get("ucp")
        if metadata is not None and (not isinstance(metadata, dict) or metadata.get("version") != UCP_VERSION):
            raise ValueError("Merchant UCP checkout response uses an unsupported version.")
        try:
            CHECKOUT_STATUS.validate_python(document.get("status"), strict=True)
            # Shopify can return a compact checkout when resolving a business outcome.
            for field, schema in (
                ("totals", CHECKOUT_TOTALS), ("currency", CHECKOUT_CURRENCY),
                ("line_items", OBJECT_LIST), ("messages", OBJECT_LIST),
            ):
                if field in document:
                    schema.validate_python(document[field], strict=True)
        except (ValidationError, RecursionError):
            raise ValueError("Merchant UCP returned an invalid checkout result.") from None
        continuation = document.get("continue_url")
        if continuation is not None and _origin(_https_url(continuation)) not in self._checkout_origins:
            raise ValueError("Merchant UCP returned an unapproved checkout URL.")
        return document

    async def checkout(self, payload: dict, request_id: str, checkout_ref: str | None = None) -> dict:
        try:
            request_id = str(UUID(request_id))
        except (ValueError, TypeError, AttributeError):
            raise ValueError("Merchant UCP checkout requires a UUID request identifier.") from None
        tool, method, path = "create_checkout", "POST", "/checkout-sessions"
        arguments = {"checkout": payload}
        if checkout_ref is not None:
            checkout_ref = _checkout_id(checkout_ref)
            tool, method = "update_checkout", "PUT"
            path += "/" + quote(checkout_ref, safe="")
            arguments["id"] = checkout_ref
        document = await self._call(
            f"{SHOPPING}.checkout", tool, arguments, method, path, request_id,
            mutation=True, payload=payload,
        )
        return self._checkout_result(document, checkout_ref)

    async def read_checkout(self, checkout_ref: str) -> dict:
        checkout_ref = _checkout_id(checkout_ref)
        document = await self._call(
            f"{SHOPPING}.checkout", "get_checkout", {"id": checkout_ref}, "GET",
            "/checkout-sessions/" + quote(checkout_ref, safe=""), str(uuid4()),
        )
        return self._checkout_result(document, checkout_ref)
