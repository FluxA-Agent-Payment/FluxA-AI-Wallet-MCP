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
from checkout_service.contract import RECEIPT_PATH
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


class BrowserProxyTest(unittest.TestCase):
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
            payload = {
                "paymentId": payment_id, "checkoutUrl": f"https://{SHOP}/cart/c/testtoken?key=fixture",
                "expectedAmountMinor": 1234, "currency": "USD", "allowedHosts": [SHOP],
                "buyerProfile": {"email": "wallet-test@example.com", "shippingAddress": ADDRESS, "billingAddress": ADDRESS},
                "cardholderName": None, "redeem": {
                    "method": "POST", "url": f"https://{VAULT}/v1/credential-redeem-sessions/"
                    "049846c6-4ded-43f2-a2ed-134668c01f68.fixture_capability_only_1234567890",
                    "expiresAt": (datetime.now(timezone.utc) + timedelta(seconds=120)).isoformat(),
                }, "callbackUrl": f"{WALLET}{PUSH}/{payment_id}/finalize",
            }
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
