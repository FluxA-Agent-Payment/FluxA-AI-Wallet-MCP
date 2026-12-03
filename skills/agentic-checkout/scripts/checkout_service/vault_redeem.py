"""Redeem a Wallet-issued CardVault capability inside the checkout sandbox."""

import asyncio
import json
import re
import time
from datetime import datetime
from urllib.parse import urlsplit

import httpx

from .contract import normalize_live_payment

REDEEM_PATH = re.compile(r"/v1/credential-redeem-sessions/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[A-Za-z0-9_-]{32,64}")


class RedemptionFailed(ValueError):
    pass


def expiry_seconds(value: str) -> float:
    expiry = datetime.fromisoformat(value)
    if expiry.tzinfo is None:
        raise ValueError("Expected an expiry timestamp with a timezone.")
    return expiry.timestamp()


def validate_redeem_url(url: str, host: str) -> None:
    target = urlsplit(url)
    if target.scheme != "https" or target.netloc != host or url != f"https://{host}{target.path}" or not REDEEM_PATH.fullmatch(target.path):
        raise ValueError("Invalid CardVault redemption URL.")


async def redeem_card(url: str, vault_host: str, name: str) -> tuple[dict, float]:
    validate_redeem_url(url, vault_host)
    try:
        async with asyncio.timeout(8), httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
            async with client.stream("POST", url, headers={"Accept": "application/json", "Accept-Encoding": "identity"}) as response:
                if response.status_code == 410:
                    raise RedemptionFailed("REDEEM_EXPIRED")
                if response.status_code != 200 or response.headers.get("Content-Encoding", "identity").lower() != "identity":
                    raise RedemptionFailed("REDEEM_UNAVAILABLE")
                body = bytearray()
                async for chunk in response.aiter_raw():
                    if len(body) + len(chunk) > 16384:
                        raise RedemptionFailed("REDEEM_UNAVAILABLE")
                    body.extend(chunk)
        result = json.loads(body)
        credential = result["data"]
    except (TimeoutError, httpx.HTTPError, UnicodeError, json.JSONDecodeError, TypeError, KeyError, RecursionError):
        raise RedemptionFailed("REDEEM_UNAVAILABLE") from None

    try:
        if result["success"] is not True or credential["dynamic_data_type"] != "DAVV":
            raise ValueError("Unsupported credential format.")
        month, year = credential["exp_month"], credential["exp_year"]
        if type(month) is not int or type(year) is not int or not 1 <= month <= 12 or not 2000 <= year <= 2099:
            raise ValueError("Invalid card expiry.")
        expiry = expiry_seconds(credential["credential_expires_at"])
        card = normalize_live_payment({
            "network_token": credential["payment_token"], "exp": f"{month:02}/{year % 100:02}",
            "security_code": credential["dynamic_value"], "name": name,
        })
    except (KeyError, TypeError, ValueError, OverflowError):
        raise RedemptionFailed("DAVV_INVALID") from None
    if expiry <= time.time():
        raise RedemptionFailed("REDEEM_EXPIRED")
    return card, expiry
