"""Search registered catalogs and open a checkout for one selected offer."""

import asyncio
from datetime import datetime
from itertools import zip_longest
from typing import Annotated
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import JSONResponse
from httpx import HTTPError, TimeoutException
from pydantic import Field

from .catalog import (
    MAX_SAFE_AMOUNT, CatalogQuery, CatalogSearchRequest, Country, ShopRequest, require_https, search_catalog, shop_call,
)
from .contract import is_hostname
from .merchant_ucp import MerchantUCP
from .offer_store import OfferError, OfferStore

SEARCH_BUDGET = 12
QUOTE_BUDGET = 30
SHOP_HANDOFF_HOSTS = {"shop.app", "checkout.shopify.com"}
SHOP_VARIANT_PREFIX = "gid://shopify/ProductVariant/"
Text = Annotated[str, Field(min_length=1, max_length=240)]
Identifier = Annotated[UUID, Field(strict=False)]


class Delivery(ShopRequest):
    country: Country
    postal_code: Text | None = None
    region: Text | None = None
    city: Text | None = None
    address1: Text | None = None
    address2: Text | None = None
    first_name: Text | None = None
    last_name: Text | None = None
    phone: Text | None = None

    def destination(self):
        names = {"country": "address_country", "city": "address_locality", "region": "address_region",
                 "address1": "street_address", "address2": "extended_address", "phone": "phone_number"}
        return {names.get(key, key): value for key, value in self.model_dump(exclude_none=True).items()}


class QuoteRequest(ShopRequest):
    offer_id: Identifier
    quantity: Annotated[int, Field(ge=1, le=100)]
    request_id: Identifier
    checkout_id: Identifier | None = None
    delivery: Delivery | None = None


def label(value, limit=240):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def money(value):
    return type(value) is int and -MAX_SAFE_AMOUNT <= value <= MAX_SAFE_AMOUNT


def currency(value):
    return isinstance(value, str) and len(value) == 3 and value.isascii() and value.isalpha() and value.isupper()


def shop_item(identity: str) -> str:
    return identity.split("?", 1)[0]


def normalize_offers(document, request, connector):
    products = document.get("products")
    if not isinstance(products, list):
        raise ValueError("The merchant catalog did not return products.")
    for product in products:
        if not isinstance(product, dict) or not isinstance(product.get("variants"), list):
            continue
        for variant in product["variants"]:
            if not isinstance(variant, dict):
                continue
            item = variant.get("id")
            variant_title = label(variant.get("title"))
            title = label(product.get("title")) or variant_title
            price, availability = variant.get("price"), variant.get("availability")
            if (not isinstance(item, str) or not 0 < len(item) <= 1024 or not title
                    or not isinstance(price, dict) or not money(price.get("amount")) or price["amount"] < 0
                    or not currency(price.get("currency"))
                    or not isinstance(availability, dict) or type(availability.get("available")) is not bool):
                continue
            shop_host = None
            if connector:
                merchant = urlsplit(connector.config.origin).hostname
                merchant_name = connector.config.name
                source = connector.config.origin
            else:
                seller = variant.get("seller") or product.get("seller")
                if not isinstance(seller, dict):
                    continue
                merchant = seller.get("domain")
                if not isinstance(merchant, str) or not merchant.endswith(".myshopify.com") or not is_hostname(merchant):
                    continue
                merchant_name = label(seller.get("name")) or merchant
                source = "shop"
                if isinstance(seller.get("url"), str):
                    try:
                        shop_host = urlsplit(require_https(seller["url"])).hostname
                    except ValueError:
                        pass
            options = [
                {"name": label(option.get("name")), "label": label(option.get("label"))}
                for option in variant.get("options", []) if isinstance(option, dict)
                and label(option.get("name")) and label(option.get("label"))
            ] if isinstance(variant.get("options"), list) else []
            terms = {"merchant": merchant, "merchant_name": merchant_name, "title": title, "options": options,
                     "price": {"amount": price["amount"], "currency": price["currency"]},
                     "available": availability["available"]}
            if variant_title and variant_title not in {title, "Default Title"}:
                terms["variant_title"] = variant_title
            route = {"source": source, "merchant": merchant, "item": item, "shop_host": shop_host,
                     "country": request.country, "currency": price["currency"], "available": availability["available"]}
            yield terms, route


def summarize_checkout(document, route, request):
    if not isinstance(document, dict):
        raise ValueError("The merchant did not return a valid checkout.")
    ref, state, quoted_currency = document.get("id"), document.get("status"), document.get("currency")
    if not isinstance(ref, str) or not 0 < len(ref) <= 2048 or not currency(quoted_currency):
        raise ValueError("The merchant did not return a valid checkout.")
    lines = document.get("line_items")
    if not isinstance(lines, list) or len(lines) != 1 or not isinstance(lines[0], dict):
        raise ValueError("The merchant checkout contains different items.")
    item = lines[0].get("item")
    identity = item.get("id") if isinstance(item, dict) else None
    if not isinstance(identity, str) or type(lines[0].get("quantity")) is not int:
        raise ValueError("The merchant checkout contains an invalid item.")
    expected_item = route["item"]
    if expected_item.startswith(SHOP_VARIANT_PREFIX) and route["merchant"].endswith(".myshopify.com"):
        identity, expected_item = shop_item(identity), shop_item(expected_item)
    if identity != expected_item or lines[0]["quantity"] != request.quantity:
        raise ValueError("The merchant checkout contains different items or quantities.")
    totals = []
    total_rows = document.get("totals", [])
    if not isinstance(total_rows, list):
        raise ValueError("The merchant checkout contains invalid totals.")
    for row in total_rows:
        if not isinstance(row, dict) or not label(row.get("type"), 80) or not money(row.get("amount")):
            raise ValueError("The merchant checkout contains invalid totals.")
        total = {"type": row["type"], "amount": row["amount"]}
        if display := label(row.get("display_text")):
            total["display_text"] = display
        totals.append(total)
    grand = [total["amount"] for total in totals if total["type"] == "total"]
    if len(grand) > 1 or (grand and grand[0] < 0) or (not grand and state == "ready_for_complete"):
        raise ValueError("The merchant checkout did not return one valid total.")
    messages = []
    native_messages = document.get("messages", [])
    if not isinstance(native_messages, list):
        raise ValueError("The merchant checkout contains invalid messages.")
    for message in native_messages:
        if isinstance(message, dict) and label(message.get("type")):
            normalized = {key: label(message[key]) for key in ("type", "code", "severity", "path")
                          if key in message and label(message[key])}
            messages.append({**normalized, "content": label(message.get("content"), 500)})
    url = document.get("continue_url")
    if url:
        if not isinstance(url, str):
            raise ValueError("The merchant checkout did not return a valid URL.")
        require_https(url)
        if route["source"] == "shop" and urlsplit(url).hostname not in {
            route["merchant"], route["shop_host"], *SHOP_HANDOFF_HOSTS,
        }:
            raise ValueError("The checkout URL belongs to an unexpected merchant.")
    status = {
        "ready_for_complete": "quoted", "incomplete": "needs_information",
        "requires_escalation": "requires_action", "canceled": "expired",
    }.get(state)
    if status is None or (state in {"ready_for_complete", "requires_escalation"} and not url):
        raise ValueError("The merchant did not return a resumable checkout.")
    result = {"checkout_id": str(request.checkout_id or request.request_id), "merchant": route["merchant"],
              "currency": quoted_currency, "totals": totals, "status": status, "messages": messages,
              "amount_provisional": state != "ready_for_complete" or document.get("amount_provisional") is True}
    if quoted_currency != route["currency"]:
        result["messages"].append({"type": "warning", "code": "currency_changed",
                                   "content": "The merchant quoted this checkout in a different currency."})
    expires = None
    if value := document.get("expires_at"):
        if not isinstance(value, str):
            raise ValueError("The merchant checkout returned an invalid expiry.")
        timestamp = datetime.fromisoformat(value)
        if timestamp.tzinfo is None:
            raise ValueError("The merchant checkout expiry is missing a timezone.")
        expires = timestamp.timestamp()
        result["expires_at"] = value
        if timestamp <= datetime.now(timestamp.tzinfo):
            result["status"] = "expired"
    if url and result["status"] != "expired":
        result["checkout_url"] = url
    return ref, result, expires


class Offers:
    def __init__(self, attempts, merchants, profile, shop_enabled):
        if merchants and not profile:
            raise ValueError("Configure an agent profile before registering UCP merchants.")
        self.store = OfferStore(attempts)
        self.merchants = {config.origin: MerchantUCP(config, profile) for config in merchants}
        if len(self.merchants) != len(merchants):
            raise ValueError("Register each UCP merchant origin once.")
        self.shop_enabled = shop_enabled
        self.search_slots = asyncio.Semaphore(8)

    async def search_source(self, request, connector):
        try:
            async with asyncio.timeout(SEARCH_BUDGET):
                async with self.search_slots:
                    document = (await connector.search(request.query, request.country, request.currency, request.limit)
                                if connector else await asyncio.to_thread(
                                    search_catalog, CatalogSearchRequest(**request.model_dump())))
                    return list(normalize_offers(document, request, connector))
        except (TimeoutError, HTTPError, ValueError):
            return None

    async def search(self, request):
        connectors = [*self.merchants.values(), *([None] if self.shop_enabled else [])]
        pages = await asyncio.gather(*(self.search_source(request, connector) for connector in connectors))
        successful = [page for page in pages if page is not None]
        if not successful:
            raise OfferError(502 if connectors else 503, "No shopping catalog is currently available.")
        interleaved = [entry for group in zip_longest(*successful) for entry in group if entry is not None]
        query = label(request.query).casefold()
        interleaved.sort(key=lambda entry: (not entry[0]["available"], entry[0]["title"].casefold() != query,
                                           entry[0]["price"]["currency"] != request.currency))
        seen, selected = set(), []
        for terms, route in interleaved:
            identity = (terms["merchant"], route["item"], terms["price"]["currency"], terms["price"]["amount"],
                        terms["available"], tuple(sorted((item["name"], item["label"]) for item in terms["options"])))
            if identity not in seen:
                seen.add(identity)
                selected.append((terms, route))
            if len(selected) == request.limit:
                break
        return {"offers": await asyncio.to_thread(self.store.save_offers, selected),
                "partial": len(successful) < len(connectors)}

    async def merchant_checkout(self, route, request, ref, key):
        context = {"address_country": route["country"], "currency": route["currency"]}
        payload = {"line_items": [{"item": {"id": route["item"]}, "quantity": request.quantity}], "context": context}
        if route["source"] == "shop":
            if not self.shop_enabled:
                raise OfferError(503, "This merchant catalog is temporarily unavailable.")
            return await self.shop_checkout(route, request, ref, key, payload)
        connector = self.merchants.get(route["source"])
        if connector is None:
            raise OfferError(503, "This merchant is temporarily unavailable.")
        current_line_id = None
        if ref:
            current = await connector.read_checkout(ref)
            if not request.delivery or current.get("status") not in {"incomplete", "ready_for_complete", "requires_escalation"}:
                return current
            summarize_checkout(current, route, request)
            current_line_id = current["line_items"][0].get("id")
            if not isinstance(current_line_id, str) or not current_line_id:
                raise ValueError("The merchant checkout did not identify the line item to update.")
            payload["line_items"][0]["id"] = current_line_id
            if isinstance(current.get("discounts"), dict) and isinstance(current["discounts"].get("codes"), list):
                payload["discounts"] = {"codes": current["discounts"]["codes"]}
        if request.delivery:
            method = {"type": "shipping", "destinations": [request.delivery.destination()]}
            if current_line_id:
                method["line_item_ids"] = [current_line_id]
            payload["fulfillment"] = {"methods": [method]}
        return await connector.checkout(payload, key, ref)

    @staticmethod
    async def shop_checkout(route, request, ref, key, payload):
        arguments = {"shop": route["merchant"]}
        current = None
        if ref:
            arguments["id"] = ref
            current = await asyncio.to_thread(shop_call, "get_checkout", arguments)
            if not request.delivery or current.get("status") not in {"incomplete", "ready_for_complete", "requires_escalation"}:
                return current
        # Shop's anonymous sessions accept market context. Full addresses belong on the merchant page.
        hints = {}
        if request.delivery:
            hints = {key: value for key, value in request.delivery.destination().items()
                     if key in {"address_region", "postal_code"}}
            payload["context"].update(hints)
        if current:
            updated = {key: value for key, value in current.items() if key not in {"next", "signals", "attribution"}}
            updated["context"] = {**updated.get("context", {}), **payload["context"]}
            payload = updated
        return await asyncio.to_thread(shop_call, "update_checkout" if ref else "create_checkout", {
            **arguments, "checkout": payload, "meta": {"idempotency-key": key},
        })

    async def quote(self, request):
        previous, route, ref = await asyncio.to_thread(self.store.claim, request)
        if previous is not None:
            return previous
        key = str(request.request_id)
        try:
            async with asyncio.timeout(QUOTE_BUDGET):
                document = await self.merchant_checkout(route, request, ref, key)
                native_ref, result, expiry = summarize_checkout(document, route, request)
                if ref and ref != native_ref:
                    raise ValueError("The merchant returned a different checkout session.")
        except (TimeoutError, TimeoutException):
            await asyncio.to_thread(self.store.fail, key, 504)
            raise OfferError(504, "The merchant checkout timed out.") from None
        except (HTTPError, ValueError):
            await asyncio.to_thread(self.store.fail, key, 502)
            raise OfferError(502, "The merchant did not return a usable checkout.") from None
        except OfferError as error:
            await asyncio.to_thread(self.store.fail, key, error.status)
            raise
        await asyncio.to_thread(self.store.complete, key, native_ref, result, expiry)
        return result


def mount_offer_routes(app: FastAPI, require_service, offers: Offers):
    auth = [Depends(require_service)]

    async def response(operation, request):
        try:
            body = await operation(request)
        except OfferError as error:
            raise HTTPException(error.status, str(error), headers={"Cache-Control": "no-store"}) from None
        return JSONResponse(body, headers={"Cache-Control": "no-store"})

    @app.post("/offers/search", dependencies=auth)
    async def search(request: CatalogQuery):
        return await response(offers.search, request)

    @app.post("/offers/quote", dependencies=auth)
    async def quote(request: QuoteRequest):
        return await response(offers.quote, request)
