"""Prove Wallet ingress and callback recovery through the public service."""

import json
import sqlite3
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import httpx
from e2b import Sandbox
from fastapi.testclient import TestClient

from checkout_service.api import create_app
from checkout_service.browser_proxy import ProxyConfig
from checkout_service.contract import CHALLENGE_PATH, RECEIPT_PATH
from checkout_service.diagnostics import TRACE_PATH
from checkout_service.template import SOURCE_MARKER, source_digest


S2S = "fixture-browser-proxy-service-token-only"
WALLET = "https://wallet.fixture.example.com"
VAULT = "vault.fixture.example.com"
SHOP = "fixture.myshopify.com"
PUSH = "/v1/browser-proxy/payments"
ADDRESS = {"firstName": "Test", "lastName": "Buyer", "address1": "1 Main St", "city": "New York",
           "province": "NY", "postalCode": "10001", "countryCode": "US", "phone": "+12125550100"}


def app(database, config=None):
    return create_app(authorize=lambda _: None, credentials=lambda _: {}, card=lambda _: {}, test_stores={},
                      bearer_token="fixture-independent-checkout-service-token",
                      database=database, template="fixture/checkout:12345678-1234-1234-1234-123456789abc",
                      browser_proxy_config=config)


def payment_payload(payment_id):
    return {
        "paymentId": payment_id, "checkoutUrl": f"https://{SHOP}/cart/c/testtoken?key=fixture",
        "expectedAmountMinor": 1234, "currency": "USD", "allowedHosts": [SHOP],
        "buyerProfile": {"email": "wallet-test@example.com", "shippingAddress": ADDRESS, "billingAddress": ADDRESS},
        "cardholderName": None, "redeem": {
            "method": "POST", "url": f"https://{VAULT}/v1/credential-redeem-sessions/"
            "049846c6-4ded-43f2-a2ed-134668c01f68.fixture_capability_only_1234567890",
            "expiresAt": (datetime.now(timezone.utc) + timedelta(seconds=120)).isoformat(),
        }, "callbackUrl": f"{WALLET}{PUSH}/{payment_id}/finalize",
    }


class BrowserProxyTest(unittest.TestCase):
    def test_issuer_code_requires_the_authenticated_original_challenge_and_dispatches_once(self):
        """Check the public Wallet continuation transport without a live credential or payment."""
        issuer = "issuer.fixture.test"
        payment_id = "bpp_issuer_fixture"
        challenge_id = "0123456789abcdef0123456789abcdef"
        code = "719042"
        submissions = []
        started = threading.Event()
        finished = threading.Event()

        class ChallengeSandbox:
            sandbox_id = "fixture-challenge"

            def __init__(self):
                self.files = self.commands = self

            def run(self, *_args, **_kwargs):
                return self

            def send_stdin(self, data, **_kwargs):
                message = json.loads(data)
                if "challengeId" in message:
                    submissions.append(message)
                else:
                    started.set()

            def read(self, path, **_kwargs):
                if path == SOURCE_MARKER:
                    return source_digest()
                if path == CHALLENGE_PATH and started.is_set():
                    return json.dumps({"challengeId": challenge_id, "expiresAt": time.time() + 12})
                if path == RECEIPT_PATH and finished.is_set():
                    return json.dumps({"status": "reconciliation_required"})
                raise FileNotFoundError

            def kill(self, **_kwargs):
                pass

        headers = {"Authorization": f"Bearer {S2S}", "Idempotency-Key": payment_id}
        path = f"{PUSH}?paymentId={payment_id}"
        config = ProxyConfig(S2S, WALLET, (VAULT,), issuer_hosts=(issuer,))
        with tempfile.TemporaryDirectory() as directory, patch.object(Sandbox, "create", return_value=ChallengeSandbox()):
            with TestClient(app(Path(directory) / "attempts.db", config)) as client:
                self.assertEqual(client.get(path).status_code, 401)
                self.assertEqual(client.patch(path, json={"challengeId": challenge_id, "code": code}).status_code, 401)
                self.assertEqual(client.get(path, headers=headers).status_code, 409)
                self.assertEqual(client.post(PUSH, headers=headers, json={
                    **payment_payload(payment_id), "threeDSIssuerHost": "foreign.fixture.test",
                }).status_code, 422)
                self.assertEqual(client.post(PUSH, headers=headers, json={
                    **payment_payload(payment_id), "threeDSIssuerHost": issuer,
                }).status_code, 202)
                try:
                    deadline = time.monotonic() + 3
                    response = client.get(path, headers=headers)
                    while response.status_code == 409 and time.monotonic() < deadline:
                        time.sleep(0.02)
                        response = client.get(path, headers=headers)
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json()["status"], "awaiting_code")
                    self.assertEqual(response.json()["challengeId"], challenge_id)
                    data = {"challengeId": challenge_id, "code": code}
                    self.assertEqual(client.patch(path, headers=headers, json={**data, "challengeId": "0" * 32}).status_code, 409)
                    self.assertEqual(client.patch(path, headers=headers, json={**data, "code": "invalid"}).status_code, 422)
                    accepted = client.patch(path, headers=headers, json=data)
                    self.assertEqual(accepted.status_code, 200)
                    self.assertEqual(accepted.json()["status"], "dispatch_started")
                    self.assertNotIn(code, accepted.text)
                    self.assertEqual(client.patch(path, headers=headers, json=data).status_code, 409)
                    self.assertEqual(submissions, [data])
                finally:
                    finished.set()

    def test_exact_replay_and_failed_callback_recover_without_second_payment(self):
        """Preserve progress and the exact callback across receipt arrival, callback failure and restart."""
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "attempts.db"
            with TestClient(app(database)) as client:
                self.assertEqual(client.post(PUSH).status_code, 503)

            ready = threading.Event()
            delivery = threading.Event()
            delivered = threading.Event()
            dispatched = []
            callbacks = []
            payment_id = "bpp_fixture_1"
            payload = payment_payload(payment_id)
            expected_callback = {"outcome": "submitted", "merchantOrderId": "gid://shopify/Order/1042",
                                 "actualAmountMinor": 1200}
            headers = {"Authorization": f"bEaReR {S2S}", "Idempotency-Key": payment_id}
            config = ProxyConfig(S2S, WALLET, (VAULT,))

            class Transport:
                sandbox_id = "fixture-sandbox-id"

                def __init__(self):
                    self.files = self.commands = self

                def run(self, *_args, **_kwargs):
                    return self

                def send_stdin(self, data, **_kwargs):
                    dispatched.append(json.loads(data))

                def read(self, path, **_kwargs):
                    if path == SOURCE_MARKER:
                        return source_digest()
                    if path == TRACE_PATH:
                        events = [["card_verified", 1796634735000, None]]
                        if ready.is_set():
                            events.append([payload["redeem"]["url"], 1796634735100, None])
                        return json.dumps({"events": events})
                    if path == RECEIPT_PATH and ready.is_set():
                        return json.dumps({"status": "submitted", "order_id": "gid://shopify/Order/1042",
                                           "actual_amount_minor": 1200})
                    raise FileNotFoundError

                def kill(self, **_kwargs):
                    pass

            async def wallet(_transport, request):
                callbacks.append((str(request.url), request.headers.get("authorization"), json.loads(request.content)))
                if not delivery.is_set():
                    delivery.set()
                    return httpx.Response(503)
                delivered.set()
                return httpx.Response(200, json={"status": "ok", "paymentId": payment_id,
                                                 "paymentStatus": "submitted", "markedSpent": True})

            with patch.object(Sandbox, "create", return_value=Transport()), \
                 patch.object(httpx.AsyncHTTPTransport, "handle_async_request", wallet):
                with TestClient(app(database, config)) as client:
                    self.assertEqual(client.post(PUSH, json=payload, headers={"Authorization": "Bearer fake-jwt"}).status_code, 401)
                    for bad in ({"callbackUrl": "https://untrusted.example.com/"}, {"allowedHosts": ["wrong.example.com"]},
                                {"redeem": {**payload["redeem"], "url": "https://untrusted.example.com/redeem"}}):
                        response = client.post(PUSH, json={**payload, **bad}, headers=headers)
                        self.assertEqual(response.status_code, 422)
                        self.assertNotIn(payload["redeem"]["url"], response.text)
                    for _ in range(2):
                        accepted = client.post(PUSH, json=payload, headers=headers)
                        self.assertEqual((accepted.status_code, accepted.json()), (202, {"accepted": True, "paymentId": payment_id}))
                    self.assertFalse(delivery.is_set())
                    conflict = client.post(PUSH, json={**payload, "expectedAmountMinor": 1300}, headers=headers)
                    self.assertEqual(conflict.status_code, 409)
                    checkpoint = []
                    deadline = time.monotonic() + 3
                    while not checkpoint and time.monotonic() < deadline:
                        with sqlite3.connect(database) as db:
                            checkpoint = db.execute("""SELECT stage FROM browser_proxy_events
                                WHERE payment_id=? AND worker_sequence IS NOT NULL""", (payment_id,)).fetchall()
                        if not checkpoint:
                            time.sleep(0.05)
                    self.assertEqual(checkpoint, [("card_verified",)])
                    self.assertFalse(delivery.is_set())
                    ready.set()
                    self.assertTrue(delivery.wait(5))
                with TestClient(app(database, config)) as client:
                    self.assertEqual(client.post(PUSH, json=payload, headers=headers).status_code, 202)
                    self.assertTrue(delivered.wait(6))
                    duplicate_id = "bpp_fixture_2"
                    native = {**payload, "paymentId": duplicate_id,
                              "checkoutUrl": f"https://{SHOP}/checkouts/cn/testtoken/en-us",
                              "callbackUrl": f"{WALLET}{PUSH}/{duplicate_id}/finalize"}
                    duplicate = client.post(PUSH, json=native, headers={**headers, "Idempotency-Key": duplicate_id})
                    self.assertEqual(duplicate.status_code, 409)

            self.assertEqual(len(dispatched), 1)
            self.assertEqual(dispatched[0]["checkout_url"], payload["checkoutUrl"])
            self.assertEqual(dispatched[0]["redeem_url"], payload["redeem"]["url"])
            self.assertNotIn(S2S, json.dumps(dispatched))
            self.assertEqual(callbacks, [(payload["callbackUrl"], f"Bearer {S2S}", expected_callback)] * 2)
            with sqlite3.connect(database) as db:
                stages = [row[0] for row in db.execute("SELECT stage FROM browser_proxy_events WHERE payment_id=?",
                                                        (payment_id,))]
            self.assertTrue({"invalid_callback", "invalid_vault_origin", "accepted", "card_verified",
                             "callback_retry", "callback_acknowledged"} <= set(stages))
            self.assertNotIn(payload["redeem"]["url"], stages)

    def test_wallet_callback_retries_only_allowlisted_failure_reasons(self):
        """Wallet receives the observed failure reason and retries the same sanitized terminal result."""
        timeout_receipt = {"status": "reconciliation_required", "actual_amount_minor": 1200}
        timeout_outcome = {"outcome": "reconciliation_required", "failureCode": "SUBMIT_TIMEOUT", "actualAmountMinor": 1200}
        identity_receipt = {"status": "aborted", "failure_code": "IDENTITY_INCOMPLETE"}
        identity_outcome = {"outcome": "aborted", "failureCode": "IDENTITY_INCOMPLETE"}
        cases = {
            "merchant_processing": (
                [["completion_in_progress", 1796634735000, None], ["merchant_receipt_timeout", 1796634795000, None]],
                timeout_receipt, timeout_outcome,
                "Shopify reported order processing in progress. No verified order receipt arrived before the observation deadline.",
            ),
            "browser_click": (
                [["pay_click_timeout", 1796634735000, None], ["merchant_receipt_timeout", 1796634760000, None]],
                timeout_receipt, timeout_outcome,
                "The browser timed out while confirming the Pay button click. The order status is unconfirmed.",
            ),
            "buyer_billing_postal": (
                [["buyer_billing_address_mismatch.postal_code", 1796634735000, None]],
                identity_receipt, identity_outcome,
                "Shopify returned a different postal code for the billing address.",
            ),
            "untrusted_buyer_field": (
                [["buyer_form_invalid.private-buyer@example.com", 1796634735000, None]],
                identity_receipt, identity_outcome,
                "Browser Proxy could not validate the buyer details for this checkout.",
            ),
        }
        config = ProxyConfig(S2S, WALLET, (VAULT,))
        for name, (events, worker_result, terminal, reason) in cases.items():
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                database = Path(directory) / "attempts.db"
                payment_id = f"bpp_{name}"
                payload = payment_payload(payment_id)
                headers = {"Authorization": f"Bearer {S2S}", "Idempotency-Key": payment_id}
                rejected = threading.Event()
                acknowledged = threading.Event()
                callbacks = []

                class Transport:
                    sandbox_id = "fixture-failed-sandbox"

                    def __init__(self):
                        self.files = self.commands = self

                    def run(self, *_args, **_kwargs):
                        return self

                    def send_stdin(self, *_args, **_kwargs):
                        pass

                    def read(self, path, **_kwargs):
                        if path == SOURCE_MARKER:
                            return source_digest()
                        if path == TRACE_PATH:
                            return json.dumps({"events": events})
                        if path == RECEIPT_PATH:
                            return json.dumps({**worker_result, "failureReason": payload["redeem"]["url"]})
                        raise FileNotFoundError

                    def kill(self, **_kwargs):
                        pass

                async def wallet(_transport, request):
                    callbacks.append((str(request.url), json.loads(request.content)))
                    if not rejected.is_set():
                        rejected.set()
                        return httpx.Response(503)
                    acknowledged.set()
                    return httpx.Response(200, json={"status": "ok", "paymentId": payment_id,
                                                     "paymentStatus": terminal["outcome"], "markedSpent": False})

                with patch.object(Sandbox, "create", return_value=Transport()), \
                     patch.object(httpx.AsyncHTTPTransport, "handle_async_request", wallet):
                    with TestClient(app(database, config)) as client:
                        self.assertEqual(client.post(PUSH, json=payload, headers=headers).status_code, 202)
                        self.assertTrue(rejected.wait(5))
                    with TestClient(app(database, config)):
                        self.assertTrue(acknowledged.wait(5))
                expected = {**terminal, "failureReason": reason}
                self.assertEqual(callbacks, [(payload["callbackUrl"], expected)] * 2)
