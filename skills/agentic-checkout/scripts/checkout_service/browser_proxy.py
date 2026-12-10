"""Accept Wallet pushes and durably report the result of one browser attempt."""

import asyncio
import hmac
import json
import logging
import re
import sqlite3
import time
from contextlib import closing
from dataclasses import dataclass, field
from hashlib import sha256
from threading import Lock
from typing import Annotated, Literal
from urllib.parse import urlsplit

import httpx
from e2b import Sandbox
from fastapi import HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .api import close_sandbox, open_sandbox, start_worker
from .attempts import UNKNOWN, checkout_digest
from .contract import (
    CHALLENGE_CODE, CHALLENGE_ID, CHALLENGE_PATH, ORDER_ID, PCI_HOST, RECEIPT_PATH, WALLET_PUSH_MODE,
    WALLET_RECEIPT_TIMEOUT, WORKER_TIMEOUT,
)
from .contract import checkout_entry_host, checkout_identity, is_hostname
from .diagnostics import IDENTITY_REASONS, TRACE_PATH, Stage, event, safe_events
from .vault_redeem import expiry_seconds, validate_redeem_url

LOGGER = logging.getLogger(__name__)
PUSH_PATH = "/v1/browser-proxy/payments"
MAX_BODY = 32 * 1024
MAX_RUNNING = 4
PAYMENT_ID = r"^bpp_[A-Za-z0-9_-]{1,123}$"
SHOPIFY_HOSTS = (PCI_HOST, "cdn.shopify.com", "checkout.shopify.com", "shop.app")
Text = Annotated[str, Field(max_length=240)]
Country = Annotated[str, Field(pattern=r"^[A-Z]{2}$")]
MinorUnits = Annotated[int, Field(gt=0, le=10**12)]
FAILURE_REASONS = {
    "AMOUNT_EXCEEDED": "The Shopify checkout total exceeded the authorized amount.",
    "CURRENCY_MISMATCH": "The Shopify checkout currency did not match the authorization.",
    "TOTAL_MISMATCH": "The Shopify checkout total changed before submission.",
    "APPROVAL_EXPIRED": "The checkout authorization expired before submission.",
    "REDEEM_EXPIRED": "The CardVault credential expired or was no longer available before submission.",
    "REDEEM_UNAVAILABLE": "Browser Proxy could not redeem the CardVault credential.",
    "DAVV_INVALID": "CardVault did not return a security code supported by this checkout.",
    "PAYMENT_FIELDS_INCOMPLETE": "Browser Proxy could not verify the Shopify card fields before submission.",
    "PAYMENT_METHOD_UNAVAILABLE": "A supported card payment method was unavailable on this checkout.",
    "IDENTITY_INCOMPLETE": "Browser Proxy could not validate the buyer details for this checkout.",
    "MANUAL_VERIFICATION": "Shopify displayed a verification step that requires buyer action.",
    "CHECKOUT_NOT_READY": "Browser Proxy could not confirm that checkout was ready to submit.",
    "CHECKOUT_UNAVAILABLE": "Browser Proxy could not open or verify the Shopify checkout.",
    "UNSUPPORTED_CHECKOUT": "Browser Proxy could not verify the required controls on this checkout.",
    "CARD_DECLINED": "Shopify displayed a card payment decline.",
    "RECEIPT_INVALID": "Browser Proxy could not validate the payment result received from the browser worker.",
    "BROWSER_UNAVAILABLE": "Browser Proxy could not start or dispatch the browser worker.",
    "BROWSER_INTERRUPTED": "The service restarted before dispatching the browser worker.",
}
SUBMISSION_REASONS = {
    Stage.RECEIPT_MISMATCH: "Shopify returned an order result that failed checkout, amount, or order ID validation.",
    Stage.HOST_RECEIPT_TIMEOUT: "Browser Proxy did not receive a final result from the E2B worker before its deadline.",
    Stage.RECOVERY_UNAVAILABLE: "Browser Proxy could not reconnect to the E2B worker to retrieve the payment result.",
    Stage.WORKER_ERROR: "The E2B worker encountered an error before it could verify the payment result.",
    Stage.SANDBOX_ERROR: "Browser Proxy encountered an error before verifying the browser payment result.",
    Stage.REVIEW_UNEXPECTED_ROUTE: "Shopify opened an unexpected page while Browser Proxy was waiting for order review.",
    Stage.REVIEW_NAVIGATION_TIMEOUT: "Browser Proxy did not reach the Shopify order review page before its deadline.",
    Stage.REVIEW_NAVIGATION_ERROR: "The browser could not verify that Shopify opened the order review page.",
    Stage.PAY_CLICK_TIMEOUT: "The browser timed out while confirming the Pay button click. The order status is unconfirmed.",
    Stage.PAY_CLICK_ERROR: "The browser encountered an error during the Pay button click. The order status is unconfirmed.",
    Stage.REVIEW_CLICK_TIMEOUT: "The browser timed out while confirming the Shopify Review button click.",
    Stage.REVIEW_CLICK_ERROR: "The browser encountered an error during the Shopify Review button click.",
    Stage.MERCHANT_RECEIPT_TIMEOUT: "No verified Shopify order receipt or decline was observed before the receipt deadline.",
    Stage.RECEIPT_READ_ERROR: "The browser could not read the Shopify payment result.",
}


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
    paymentId: Annotated[str, Field(pattern=PAYMENT_ID)]
    checkoutUrl: Annotated[str, Field(max_length=2048)]
    expectedAmountMinor: MinorUnits
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
    allowedHosts: Annotated[list[Text], Field(min_length=1, max_length=32)]
    buyerProfile: Profile
    cardholderName: Text | None = None
    redeem: Capability
    callbackUrl: Annotated[str, Field(max_length=512)]
    threeDSIssuerHost: Annotated[str, Field(max_length=253)] | None = None


class ChallengeCode(Input):
    challengeId: Annotated[str, Field(pattern=CHALLENGE_ID.pattern, min_length=32, max_length=32)]
    code: Annotated[str, Field(pattern=CHALLENGE_CODE.pattern, min_length=4, max_length=8, repr=False)]


@dataclass(frozen=True)
class ProxyConfig:
    token: str = field(repr=False)
    wallet_base: str
    vault_hosts: tuple[str, ...]
    checkout_hosts: tuple[str, ...] = ()
    issuer_hosts: tuple[str, ...] = ()
    checkout_redirects: tuple[tuple[str, str], ...] = ()

    def __post_init__(self):
        url = urlsplit(self.wallet_base)
        if (not re.fullmatch(r"[A-Za-z0-9._~+/-]{32,256}=*", self.token)
                or url.scheme != "https" or not is_hostname(url.netloc) or self.wallet_base != f"https://{url.netloc}"
                or not self.vault_hosts or not all(map(is_hostname, (*self.vault_hosts, *self.checkout_hosts, *self.issuer_hosts)))):
            raise ValueError("Configure the Browser Proxy token, HTTPS Wallet origin and exact CardVault hosts.")
        redirects = dict(self.checkout_redirects)
        reserved = {*SHOPIFY_HOSTS, *self.vault_hosts, *self.issuer_hosts, url.netloc}
        if (len(redirects) != len(self.checkout_redirects) or len(set(redirects.values())) != len(redirects)
                or any(not entry.endswith(".myshopify.com") or target.endswith(".myshopify.com")
                       or not is_hostname(entry) or not is_hostname(target) or entry in reserved or target in reserved
                       for entry, target in redirects.items())):
            raise ValueError("Configure unique Shopify storefronts and exact, merchant-owned checkout destinations.")

    def callback(self, payment_id):
        return f"{self.wallet_base}{PUSH_PATH}/{payment_id}/finalize"


def failure(outcome: str, code: str) -> dict:
    return {"outcome": outcome, "failureCode": code}


def submission_reason(stages: set[str]) -> str:
    if Stage.THREE_DS_UNCONFIRMED in stages or (
            Stage.THREE_DS_AWAITING_CODE in stages and Stage.THREE_DS_CODE_SUBMITTED not in stages):
        return "The issuer challenge did not complete before the payment observation ended."
    if Stage.THREE_DS_CODE_SUBMITTED in stages:
        return "Browser Proxy submitted the issuer verification code. No verified Shopify order receipt arrived."
    if {Stage.COMPLETION_IN_PROGRESS, Stage.MERCHANT_RECEIPT_TIMEOUT} <= stages:
        return "Shopify reported order processing in progress. No verified order receipt arrived before the observation deadline."
    return next((reason for stage, reason in SUBMISSION_REASONS.items() if stage in stages),
                "Browser Proxy could not verify whether the Shopify payment completed.")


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


@dataclass(repr=False)
class ChallengeChannel:
    sandbox: Sandbox
    worker: object
    lock: Lock = field(default_factory=Lock)
    closed: bool = False
    sent: bool = False

    def exchange(self, submission: ChallengeCode | None) -> dict:
        with self.lock:
            if self.closed:
                raise HTTPException(409, "The checkout session is closed.")
            try:
                challenge = json.loads(self.sandbox.files.read(CHALLENGE_PATH, request_timeout=2))
                challenge_id, expires = challenge["challengeId"], challenge["expiresAt"]
                if not CHALLENGE_ID.fullmatch(challenge_id) or not time.time() < expires:
                    raise ValueError("Invalid challenge.")
            except Exception:
                raise HTTPException(409, "No active issuer challenge.") from None
            if submission:
                if self.sent or submission.challengeId != challenge_id:
                    raise HTTPException(409, "The code does not match an open challenge.")
                # The worker may receive the code even if E2B does not acknowledge the write.
                self.sent = True
                try:
                    self.worker.send_stdin(submission.model_dump_json() + "\n", request_timeout=3)
                except Exception:
                    raise HTTPException(503, "The code delivery could not be confirmed.") from None
            return {"challengeId": challenge_id, "expiresAt": expires,
                    "status": "dispatch_started" if self.sent else "awaiting_code"}


class BrowserProxy:
    def __init__(self, config, attempts, template, digest):
        self.config, self.attempts, self.template, self.digest = config, attempts, template, digest
        self.jobs = set()
        self.challenges: dict[str, ChallengeChannel] = {}
        self.wake = asyncio.Event()
        with self.attempts.connection() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS browser_proxy_payments (
                id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, checkout_digest TEXT UNIQUE,
                ceiling INTEGER NOT NULL, deadline REAL NOT NULL, sandbox_id TEXT,
                result TEXT, callback_at REAL, deliveries INTEGER NOT NULL DEFAULT 0
            )""")
            db.execute("""CREATE TABLE IF NOT EXISTS browser_proxy_events (
                id INTEGER PRIMARY KEY, payment_id TEXT NOT NULL, stage TEXT NOT NULL,
                at_ms INTEGER NOT NULL, http_status INTEGER, worker_sequence INTEGER,
                UNIQUE(payment_id, worker_sequence)
            )""")

    def save_events(self, payment_id, rows):
        try:
            with closing(sqlite3.connect(self.attempts.path, timeout=0.1)) as db, db:
                db.executemany("""INSERT OR IGNORE INTO browser_proxy_events
                    (payment_id, stage, at_ms, http_status, worker_sequence) VALUES (?,?,?,?,?)""", rows)
        except sqlite3.Error:
            LOGGER.warning("Browser Proxy diagnostics could not be saved for %s.", payment_id)
            return False
        return True

    def record(self, payment_id, stage, http_status=None):
        self.save_events(payment_id, [(payment_id, *event(stage, http_status), None)])

    def collect_worker_events(self, payment_id, sandbox, saved):
        try:
            payload = json.loads(sandbox.files.read(TRACE_PATH, request_timeout=1))
            events = safe_events(payload.get("events")) if isinstance(payload, dict) else []
        except Exception:
            return saved
        if len(events) > saved:
            rows = [(payment_id, *entry, index) for index, entry in enumerate(events[saved:], start=saved)]
            if self.save_events(payment_id, rows):
                return len(events)
        return saved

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
            code = result.get("failureCode")
            if code:
                reason = FAILURE_REASONS.get(code, "Browser Proxy could not complete the checkout.")
                if code in {"IDENTITY_INCOMPLETE", "SUBMIT_TIMEOUT"}:
                    stages = [row["stage"] for row in db.execute(
                        "SELECT stage FROM browser_proxy_events WHERE payment_id=? ORDER BY id DESC", (payment_id,),
                    )]
                    if code == "SUBMIT_TIMEOUT":
                        reason = submission_reason(set(stages))
                    else:
                        reason = next((IDENTITY_REASONS[stage] for stage in stages if stage in IDENTITY_REASONS), reason)
                result = {**result, "failureReason": reason}
            db.execute("""UPDATE browser_proxy_payments SET result=?,callback_at=0,
                       checkout_digest=CASE WHEN ? THEN NULL ELSE checkout_digest END WHERE id=? AND result IS NULL""",
                       (json.dumps(result), result["outcome"] in {"aborted", "payment_failed"}, payment_id))

    def wait_receipt(self, payment_id, sandbox, deadline, ceiling):
        saved = 0
        next_collection = 0
        while True:
            result = receipt(sandbox, ceiling)
            remaining = deadline - time.time()
            if result or remaining <= 0 or time.monotonic() >= next_collection:
                saved = self.collect_worker_events(payment_id, sandbox, saved)
                next_collection = time.monotonic() + 2
            if result:
                return result
            if remaining <= 0:
                result = receipt(sandbox, ceiling)
                if result:
                    self.collect_worker_events(payment_id, sandbox, saved)
                    return result
                self.record(payment_id, Stage.HOST_RECEIPT_TIMEOUT)
                return failure(UNKNOWN, "SUBMIT_TIMEOUT")
            time.sleep(min(0.5, remaining))

    def execute(self, payment_id, payload, deadline):
        sandbox = None
        channel = None
        result = failure("aborted", "BROWSER_UNAVAILABLE")
        try:
            sandbox_key = "wallet-" + sha256(payment_id.encode()).hexdigest()
            issuer = payload.get("three_ds_issuer")
            issuer_hosts = (urlsplit(issuer).hostname,) if issuer else ()
            entry_host = checkout_entry_host(payload["checkout_url"])
            sandbox = open_sandbox(self.template, self.digest,
                                   (entry_host, payload["checkout_host"], payload["vault_host"], *SHOPIFY_HOSTS, *issuer_hosts),
                                   sandbox_key, expires_at=payload["expires_at"])
            self.record(payment_id, Stage.SANDBOX_STARTED)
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
                self.record(payment_id, Stage.WORKER_DISPATCH_UNCONFIRMED)
            else:
                self.record(payment_id, Stage.WORKER_DISPATCHED)
            if issuer:
                channel = ChallengeChannel(sandbox, worker)
                self.challenges[payment_id] = channel
            result = self.wait_receipt(payment_id, sandbox, deadline, payload["expected_amount_minor"])
        except Exception:
            self.record(payment_id, Stage.SANDBOX_ERROR)
        finally:
            if channel:
                with channel.lock:
                    channel.closed = True
                    self.challenges.pop(payment_id, None)
            if result:
                self.finish(payment_id, result)
                self.record(payment_id, Stage.FINISHED)
            if sandbox:
                close_sandbox(sandbox)

    def recover(self, row):
        sandbox = None
        result = failure(UNKNOWN, "SUBMIT_TIMEOUT")
        try:
            self.record(row["id"], Stage.RECOVERY)
            while time.time() < row["deadline"]:
                try:
                    sandbox = Sandbox.connect(row["sandbox_id"], request_timeout=3)
                    break
                except Exception:
                    time.sleep(1)
            if sandbox:
                result = self.wait_receipt(row["id"], sandbox, row["deadline"], row["ceiling"])
            else:
                self.record(row["id"], Stage.RECOVERY_UNAVAILABLE)
        finally:
            self.finish(row["id"], result)
            self.record(row["id"], Stage.FINISHED)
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
                self.record(row["id"], Stage.FINISHED)

    async def deliver(self, stop):
        async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
            while not stop.is_set():
                self.wake.clear()
                with self.attempts.connection() as db:
                    row = db.execute("""SELECT id,result,deliveries FROM browser_proxy_payments
                        WHERE callback_at<=? ORDER BY callback_at LIMIT 1""", (time.time(),)).fetchone()
                if row:
                    delay = min(60, 2 ** min(row["deliveries"], 6))
                    http_status = None
                    try:
                        result = json.loads(row["result"])
                        async with asyncio.timeout(5):
                            reply = await client.post(self.config.callback(row["id"]), json=result,
                                                      headers={"Authorization": f"Bearer {self.config.token}"})
                        http_status = reply.status_code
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
                    if delay is None:
                        self.record(row["id"], Stage.CALLBACK_ACKNOWLEDGED, http_status)
                    elif not row["deliveries"]:
                        self.record(row["id"], Stage.CALLBACK_RETRY, http_status)
                    continue
                try:
                    await asyncio.wait_for(self.wake.wait(), timeout=1)
                except TimeoutError:
                    pass


def mount_browser_proxy(app, proxy):
    def authorize(request: Request):
        if proxy is None:
            raise HTTPException(503, "Browser Proxy is unavailable.")
        scheme, _, token = request.headers.get("authorization", "").strip().partition(" ")
        if scheme.lower() != "bearer" or not hmac.compare_digest(token.strip().encode(), proxy.config.token.encode()):
            raise HTTPException(401, "Invalid Browser Proxy bearer token.")

    @app.get(PUSH_PATH)
    @app.patch(PUSH_PATH)
    async def issuer_challenge(request: Request, paymentId: Annotated[str, Query(pattern=PAYMENT_ID)] = ""):
        authorize(request)
        channel = proxy.challenges.get(paymentId)
        if channel is None:
            raise HTTPException(409, "No active issuer challenge.")
        submission = None
        if request.method == "PATCH":
            body = bytearray()
            async for chunk in request.stream():
                if len(body) + len(chunk) > 256:
                    raise HTTPException(413, "The challenge response is too large.")
                body.extend(chunk)
            try:
                submission = ChallengeCode.model_validate_json(bytes(body))
                if not CHALLENGE_ID.fullmatch(submission.challengeId) or not CHALLENGE_CODE.fullmatch(submission.code):
                    raise ValueError("Invalid challenge response.")
            except (ValidationError, ValueError):
                raise HTTPException(422, "Invalid issuer challenge response.") from None
        result = await asyncio.to_thread(channel.exchange, submission)
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @app.post(PUSH_PATH, status_code=202)
    async def push(request: Request):
        authorize(request)
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_BODY:
                raise HTTPException(413, "Browser Proxy payload is too large.")
            body.extend(chunk)
        reported_id = request.headers.get("idempotency-key", "")
        stage = Stage.INVALID_PAYLOAD
        try:
            payment = Payment.model_validate_json(bytes(body))
            reported_id = payment.paymentId
            stage = Stage.INVALID_IDEMPOTENCY
            if request.headers.get("idempotency-key") != reported_id:
                raise ValueError("Missing payment idempotency binding.")
            stage = Stage.INVALID_CHECKOUT_URL
            host = checkout_entry_host(payment.checkoutUrl)
            entry_path = urlsplit(payment.checkoutUrl).path
            checkout_host = host
            if entry_path.startswith("/cart/c/"):
                checkout_token = entry_path.rstrip("/").rsplit("/", 1)[-1]
                checkout_host = dict(proxy.config.checkout_redirects).get(host, host)
            else:
                _, checkout_token = checkout_identity(payment.checkoutUrl)
            stage = Stage.INVALID_MERCHANT_SCOPE
            if (not all(map(is_hostname, payment.allowedHosts))
                    or not any(host == allowed or host.endswith("." + allowed) for allowed in payment.allowedHosts)):
                raise ValueError("Invalid merchant scope.")
            stage = Stage.UNSUPPORTED_MERCHANT
            if not host.endswith(".myshopify.com") and host not in proxy.config.checkout_hosts:
                raise ValueError("Unsupported merchant host.")
            issuer_host = payment.threeDSIssuerHost
            if issuer_host is not None and (issuer_host in {host, checkout_host} or issuer_host not in proxy.config.issuer_hosts):
                raise ValueError("Unsupported issuer host.")
            stage = Stage.INVALID_VAULT_ORIGIN
            vault_host = urlsplit(payment.redeem.url).netloc
            if vault_host not in proxy.config.vault_hosts:
                raise ValueError("Unexpected vault origin.")
            stage = Stage.INVALID_CALLBACK
            if payment.callbackUrl != proxy.config.callback(payment.paymentId):
                raise ValueError("Unexpected callback endpoint.")
            stage = Stage.INVALID_REDEEM
            validate_redeem_url(payment.redeem.url, vault_host)
            expires_at = min(expiry_seconds(payment.redeem.expiresAt), time.time() + WORKER_TIMEOUT)
        except (ValidationError, ValueError, OverflowError):
            if re.fullmatch(PAYMENT_ID, reported_id):
                proxy.record(reported_id, stage, 422)
            raise HTTPException(422, "Invalid Browser Proxy payment payload or unsupported checkout.") from None
        profile = payment.buyerProfile.checkout()
        billing = profile["billing"]
        name = payment.cardholderName or f"{billing['first_name']} {billing['last_name']}"
        payload = {
            "card_mode": WALLET_PUSH_MODE, "checkout_url": payment.checkoutUrl, "checkout_host": checkout_host,
            "profile": profile, "cardholder_name": name, "expected_amount_minor": payment.expectedAmountMinor,
            "currency": payment.currency, "expires_at": expires_at, "redeem_url": payment.redeem.url, "vault_host": vault_host,
        }
        if issuer_host:
            payload["three_ds_issuer"] = f"https://{issuer_host}"
        fields = payment.model_dump(exclude=None if issuer_host else {"threeDSIssuerHost"})
        fingerprint = sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()
        # Wallet's pre-submit budget plus the longest read-only receipt wait fits in the E2B lease.
        deadline = expires_at + WALLET_RECEIPT_TIMEOUT + 5
        created = proxy.accept(payment.paymentId, fingerprint, checkout_digest(checkout_token), payment.expectedAmountMinor, deadline)
        if created:
            proxy.record(payment.paymentId, Stage.ACCEPTED, 202)
            proxy.start(proxy.execute, payment.paymentId, payload, deadline)
        return JSONResponse({"accepted": True, "paymentId": payment.paymentId}, status_code=202,
                            headers={"Cache-Control": "no-store"})
