"""Accept Wallet pushes and durably report the result of one browser attempt."""

import asyncio
import hmac
import json
import logging
import re
import sqlite3
import time
from dataclasses import dataclass, field
from hashlib import sha256
from typing import Annotated, Literal
from urllib.parse import urlsplit

import httpx
from e2b import Sandbox
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .api import close_sandbox, open_sandbox, start_worker
from .attempts import UNKNOWN, checkout_digest
from .contract import ORDER_ID, PCI_HOST, RECEIPT_PATH, RECEIPT_TIMEOUT, WALLET_PUSH_MODE, WORKER_TIMEOUT
from .contract import checkout_entry_host, checkout_identity, is_hostname
from .vault_redeem import expiry_seconds, validate_redeem_url

LOGGER = logging.getLogger(__name__)
PUSH_PATH = "/v1/browser-proxy/payments"
MAX_BODY = 32 * 1024
MAX_RUNNING = 4
SHOPIFY_HOSTS = (PCI_HOST, "cdn.shopify.com", "checkout.shopify.com", "shop.app")
Text = Annotated[str, Field(max_length=240)]
Country = Annotated[str, Field(pattern=r"^[A-Z]{2}$")]
MinorUnits = Annotated[int, Field(gt=0, le=10**12)]


class Input(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class Address(Input):
    firstName: Text
    lastName: Text
    address1: Text
    address2: Text | None = None
    city: Text
    province: Text | None = None
    postalCode: Text | None = None
    countryCode: Country
    phone: Text | None = None

    def checkout(self, phone: str | None):
        return {
            "first_name": self.firstName, "last_name": self.lastName,
            "address1": self.address1, "address2": self.address2 or "", "city": self.city,
            "state": self.province or "", "postal": self.postalCode or "", "country": self.countryCode,
            "phone": self.phone or phone or "",
        }


class Profile(Input):
    email: Annotated[str, Field(max_length=254, pattern=r"^[^\s@]+@[^\s@]+$")]
    phone: Text | None = None
    shippingAddress: Address
    billingAddress: Address

    def checkout(self):
        delivery = self.shippingAddress.checkout(self.phone)
        billing = self.billingAddress.checkout(self.phone)
        return {"email": self.email, "delivery": delivery, "billing": {**billing, "same_as_delivery": billing == delivery}}


class Capability(Input):
    method: Literal["POST"]
    url: Annotated[str, Field(max_length=600)]
    expiresAt: Annotated[str, Field(max_length=64)]


class Payment(Input):
    paymentId: Annotated[str, Field(pattern=r"^bpp_[A-Za-z0-9_-]{1,123}$")]
    checkoutUrl: Annotated[str, Field(max_length=2048)]
    expectedAmountMinor: MinorUnits
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
    allowedHosts: Annotated[list[Text], Field(min_length=1, max_length=32)]
    buyerProfile: Profile
    cardholderName: Text | None = None
    redeem: Capability
    callbackUrl: Annotated[str, Field(max_length=512)]


@dataclass(frozen=True)
class ProxyConfig:
    token: str = field(repr=False)
    wallet_base: str
    vault_hosts: tuple[str, ...]
    checkout_hosts: tuple[str, ...] = ()

    def __post_init__(self):
        url = urlsplit(self.wallet_base)
        if (not re.fullmatch(r"[A-Za-z0-9._~+/-]{32,256}=*", self.token)
                or url.scheme != "https" or not is_hostname(url.netloc) or self.wallet_base != f"https://{url.netloc}"
                or not self.vault_hosts or not all(map(is_hostname, (*self.vault_hosts, *self.checkout_hosts)))):
            raise ValueError("Configure the Browser Proxy token, HTTPS Wallet origin and exact CardVault hosts.")

    def callback(self, payment_id):
        return f"{self.wallet_base}{PUSH_PATH}/{payment_id}/finalize"


def failure(outcome: str, code: str) -> dict:
    return {"outcome": outcome, "failureCode": code}


def receipt(sandbox, ceiling):
    try:
        result = json.loads(sandbox.files.read(RECEIPT_PATH, request_timeout=3))
        outcome = result["status"]
        actual = result.get("actual_amount_minor")
        if actual is not None and (type(actual) is not int or not 0 < actual <= 10**12):
            return failure(UNKNOWN, "RECEIPT_INVALID")
        if outcome == "submitted":
            order = result["order_id"]
            if not isinstance(order, str) or not ORDER_ID.fullmatch(order) or actual is None or actual > ceiling:
                return failure(UNKNOWN, "RECEIPT_INVALID")
            return {"outcome": outcome, "merchantOrderId": order, "actualAmountMinor": actual}
        if outcome == "payment_failed":
            value = failure(outcome, "CARD_DECLINED")
        elif outcome == UNKNOWN:
            value = failure(outcome, "SUBMIT_TIMEOUT")
        elif outcome == "aborted" and re.fullmatch(r"[A-Z_]{1,64}", result["failure_code"]):
            value = failure(outcome, result["failure_code"])
        else:
            return failure(UNKNOWN, "RECEIPT_INVALID")
        return {**value, **({"actualAmountMinor": actual} if actual is not None else {})}
    except (KeyError, TypeError, ValueError):
        return failure(UNKNOWN, "RECEIPT_INVALID")
    except Exception:
        return None


class BrowserProxy:
    def __init__(self, config, attempts, template, digest):
        self.config, self.attempts, self.template, self.digest = config, attempts, template, digest
        self.jobs = set()
        self.wake = asyncio.Event()
        with self.attempts.connection() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS browser_proxy_payments (
                id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, checkout_digest TEXT UNIQUE,
                ceiling INTEGER NOT NULL, deadline REAL NOT NULL, sandbox_id TEXT,
                result TEXT, callback_at REAL, deliveries INTEGER NOT NULL DEFAULT 0
            )""")

    def accept(self, payment_id, fingerprint, digest, ceiling, deadline):
        with self.attempts.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT fingerprint FROM browser_proxy_payments WHERE id=?", (payment_id,)).fetchone()
            if row:
                if row["fingerprint"] != fingerprint:
                    raise HTTPException(409, "The payment ID already has a different payload.")
                return False
            active = db.execute("SELECT count(*) FROM browser_proxy_payments WHERE result IS NULL").fetchone()[0]
            if active >= MAX_RUNNING:
                raise HTTPException(429, "Browser Proxy capacity is unavailable.")
            try:
                db.execute("""INSERT INTO browser_proxy_payments (id,fingerprint,checkout_digest,ceiling,deadline)
                              VALUES(?,?,?,?,?)""", (payment_id, fingerprint, digest, ceiling, deadline))
            except sqlite3.IntegrityError:
                raise HTTPException(409, "This checkout already has a payment attempt.") from None
            return True

    def finish(self, payment_id, result):
        with self.attempts.connection() as db:
            db.execute("""UPDATE browser_proxy_payments SET result=?,callback_at=0,
                       checkout_digest=CASE WHEN ? THEN NULL ELSE checkout_digest END WHERE id=? AND result IS NULL""",
                       (json.dumps(result), result["outcome"] in {"aborted", "payment_failed"}, payment_id))

    def wait_receipt(self, sandbox, deadline, ceiling):
        while time.time() < deadline:
            result = receipt(sandbox, ceiling)
            if result:
                return result
            time.sleep(0.5)
        return receipt(sandbox, ceiling) or failure(UNKNOWN, "SUBMIT_TIMEOUT")

    def execute(self, payment_id, payload, deadline):
        sandbox = None
        result = failure("aborted", "BROWSER_UNAVAILABLE")
        try:
            sandbox_key = "wallet-" + sha256(payment_id.encode()).hexdigest()
            sandbox = open_sandbox(self.template, self.digest, (payload["checkout_host"], payload["vault_host"], *SHOPIFY_HOSTS),
                                   sandbox_key, expires_at=payload["expires_at"])
            worker = start_worker(sandbox, "purchase_worker", max(1, int(deadline - time.time())))
            if time.time() >= payload["expires_at"]:
                result = failure("aborted", "REDEEM_EXPIRED")
                return
            with self.attempts.connection() as db:
                dispatched = db.execute("""UPDATE browser_proxy_payments SET sandbox_id=?
                    WHERE id=? AND sandbox_id IS NULL AND result IS NULL""", (sandbox.sandbox_id, payment_id)).rowcount == 1
            if not dispatched:
                result = None
                sandbox = None
                return
            result = failure(UNKNOWN, "SUBMIT_TIMEOUT")
            try:
                worker.send_stdin(json.dumps(payload) + "\n", request_timeout=8)
            except Exception:
                pass
            result = self.wait_receipt(sandbox, deadline, payload["expected_amount_minor"])
        except Exception:
            LOGGER.warning("Browser Proxy execution interrupted.")
        finally:
            if result:
                self.finish(payment_id, result)
            if sandbox:
                close_sandbox(sandbox)

    def recover(self, row):
        sandbox = None
        result = failure(UNKNOWN, "SUBMIT_TIMEOUT")
        try:
            while time.time() < row["deadline"]:
                try:
                    sandbox = Sandbox.connect(row["sandbox_id"], request_timeout=3)
                    break
                except Exception:
                    time.sleep(1)
            if sandbox:
                result = self.wait_receipt(sandbox, row["deadline"], row["ceiling"])
        finally:
            self.finish(row["id"], result)
            if sandbox:
                close_sandbox(sandbox)

    def start(self, operation, *args):
        async def run():
            try:
                await asyncio.to_thread(operation, *args)
            except Exception:
                LOGGER.error("Browser Proxy result requires recovery.")
            finally:
                self.wake.set()

        job = asyncio.create_task(run())
        self.jobs.add(job)
        job.add_done_callback(self.jobs.discard)

    def resume(self):
        with self.attempts.connection() as db:
            rows = db.execute("SELECT * FROM browser_proxy_payments WHERE result IS NULL").fetchall()
        for row in rows:
            if row["sandbox_id"]:
                self.start(self.recover, row)
            else:
                self.finish(row["id"], failure("aborted", "BROWSER_INTERRUPTED"))

    async def deliver(self, stop):
        async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
            while not stop.is_set():
                self.wake.clear()
                with self.attempts.connection() as db:
                    row = db.execute("""SELECT id,result,deliveries FROM browser_proxy_payments
                        WHERE callback_at<=? ORDER BY callback_at LIMIT 1""", (time.time(),)).fetchone()
                if row:
                    delay = min(60, 2 ** min(row["deliveries"], 6))
                    try:
                        result = json.loads(row["result"])
                        async with asyncio.timeout(5):
                            reply = await client.post(self.config.callback(row["id"]), json=result,
                                                      headers={"Authorization": f"Bearer {self.config.token}"})
                        if reply.status_code == 200:
                            confirmation = reply.json()
                            if (confirmation.get("status") == "ok" and confirmation.get("paymentId") == row["id"]
                                    and confirmation.get("paymentStatus") == result["outcome"]
                                    and confirmation.get("markedSpent") is (result["outcome"] == "submitted")):
                                delay = None
                    except (TimeoutError, httpx.HTTPError, ValueError, AttributeError):
                        pass
                    with self.attempts.connection() as db:
                        db.execute("UPDATE browser_proxy_payments SET callback_at=?,deliveries=deliveries+1 WHERE id=?",
                                   (None if delay is None else time.time() + delay, row["id"]))
                    continue
                try:
                    await asyncio.wait_for(self.wake.wait(), timeout=1)
                except TimeoutError:
                    pass


def mount_browser_proxy(app, proxy):
    @app.post(PUSH_PATH, status_code=202)
    async def push(request: Request):
        if proxy is None:
            raise HTTPException(503, "Browser Proxy is unavailable.")
        scheme, _, token = request.headers.get("authorization", "").strip().partition(" ")
        if scheme.lower() != "bearer" or not hmac.compare_digest(token.strip().encode(), proxy.config.token.encode()):
            raise HTTPException(401, "Invalid Browser Proxy bearer token.")
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_BODY:
                raise HTTPException(413, "Browser Proxy payload is too large.")
            body.extend(chunk)
        try:
            payment = Payment.model_validate_json(bytes(body))
            if request.headers.get("idempotency-key") != payment.paymentId:
                raise ValueError("Missing payment idempotency binding.")
            host = checkout_entry_host(payment.checkoutUrl)
            entry_path = urlsplit(payment.checkoutUrl).path
            if entry_path.startswith("/cart/c/"):
                checkout_token = entry_path.rstrip("/").rsplit("/", 1)[-1]
            else:
                _, checkout_token = checkout_identity(payment.checkoutUrl)
            if (not all(map(is_hostname, payment.allowedHosts))
                    or not any(host == allowed or host.endswith("." + allowed) for allowed in payment.allowedHosts)):
                raise ValueError("Invalid merchant scope.")
            if not host.endswith(".myshopify.com") and host not in proxy.config.checkout_hosts:
                raise ValueError("Unsupported merchant host.")
            vault_host = urlsplit(payment.redeem.url).netloc
            if vault_host not in proxy.config.vault_hosts or payment.callbackUrl != proxy.config.callback(payment.paymentId):
                raise ValueError("Unexpected upstream endpoint.")
            validate_redeem_url(payment.redeem.url, vault_host)
            expires_at = min(expiry_seconds(payment.redeem.expiresAt), time.time() + WORKER_TIMEOUT)
        except (ValidationError, ValueError, OverflowError):
            raise HTTPException(422, "Invalid Browser Proxy payment payload or unsupported checkout.") from None
        profile = payment.buyerProfile.checkout()
        billing = profile["billing"]
        name = payment.cardholderName or f"{billing['first_name']} {billing['last_name']}"
        payload = {
            "card_mode": WALLET_PUSH_MODE, "checkout_url": payment.checkoutUrl, "checkout_host": host,
            "profile": profile, "cardholder_name": name, "expected_amount_minor": payment.expectedAmountMinor,
            "currency": payment.currency, "expires_at": expires_at, "redeem_url": payment.redeem.url, "vault_host": vault_host,
        }
        fingerprint = sha256(json.dumps(payment.model_dump(), sort_keys=True).encode()).hexdigest()
        deadline = expires_at + RECEIPT_TIMEOUT + 5
        created = proxy.accept(payment.paymentId, fingerprint, checkout_digest(checkout_token), payment.expectedAmountMinor, deadline)
        if created:
            proxy.start(proxy.execute, payment.paymentId, payload, deadline)
        return JSONResponse({"accepted": True, "paymentId": payment.paymentId}, status_code=202,
                            headers={"Cache-Control": "no-store"})
