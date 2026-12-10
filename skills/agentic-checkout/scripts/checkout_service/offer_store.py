"""Bind offers and checkout requests to the service's durable SQLite state."""

import hashlib
import json
import time
from uuid import uuid4

from .purchase_store import encode

OFFER_LIFETIME = 15 * 60
QUOTE_REQUEST_WINDOW = 40


class OfferError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status


class OfferStore:
    def __init__(self, attempts):
        self.connection = attempts.connection
        with self.connection() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS shopping_offers (
                    id TEXT PRIMARY KEY, route TEXT NOT NULL, expires_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS shopping_offers_expiry ON shopping_offers(expires_at);
                CREATE TABLE IF NOT EXISTS shopping_checkouts (
                    id TEXT PRIMARY KEY, offer_id TEXT NOT NULL, quantity INTEGER NOT NULL, request_id TEXT NOT NULL,
                    native_ref TEXT, result TEXT, expires_at REAL
                );
                CREATE INDEX IF NOT EXISTS shopping_checkout_offer ON shopping_checkouts(offer_id);
                CREATE TABLE IF NOT EXISTS shopping_quote_requests (
                    id TEXT PRIMARY KEY, checkout_id TEXT NOT NULL, binding TEXT NOT NULL,
                    expires_at REAL NOT NULL, error INTEGER, done INTEGER NOT NULL DEFAULT 0
                );
            """)

    def save_offers(self, offers):
        expires_at = time.time() + OFFER_LIFETIME
        identified = [(str(uuid4()), terms, route) for terms, route in offers]
        with self.connection() as db:
            db.execute("""DELETE FROM shopping_offers WHERE expires_at <= ?
                AND NOT EXISTS (SELECT 1 FROM shopping_checkouts WHERE offer_id=shopping_offers.id)""", (time.time(),))
            db.executemany("INSERT INTO shopping_offers VALUES (?,?,?)",
                           [(identity, encode(route), expires_at) for identity, _, route in identified])
        return [{**terms, "offer_id": identity} for identity, terms, _ in identified]

    @staticmethod
    def view(checkout):
        result = json.loads(checkout["result"])
        if checkout["expires_at"] is not None and checkout["expires_at"] <= time.time():
            result["status"] = "expired"
            result.pop("checkout_url", None)
        return result

    @staticmethod
    def progress(operation):
        if operation["error"]:
            raise OfferError(operation["error"], "The merchant did not return a usable checkout for this request.")
        if operation["expires_at"] <= time.time():
            raise OfferError(502, "The merchant checkout outcome is unknown for this request.")
        raise OfferError(409, "This checkout request is in progress. Retry using the same request ID.")

    def claim(self, request):
        request_id = str(request.request_id)
        checkout_id = str(request.checkout_id or request.request_id)
        offer_id = str(request.offer_id)
        binding = hashlib.sha256(encode(request.model_dump(mode="json")).encode()).hexdigest()
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            operation = db.execute("SELECT * FROM shopping_quote_requests WHERE id=?", (request_id,)).fetchone()
            checkout = db.execute("SELECT * FROM shopping_checkouts WHERE id=?", (checkout_id,)).fetchone()
            if operation:
                if operation["binding"] != binding or operation["checkout_id"] != checkout_id:
                    raise OfferError(409, "This request ID belongs to different checkout terms.")
                if not operation["done"]:
                    self.progress(operation)
                latest = db.execute("SELECT * FROM shopping_quote_requests WHERE id=?",
                                    (checkout["request_id"],)).fetchone()
                if not latest["done"]:
                    self.progress(latest)
                return self.view(checkout), None, None

            offer = db.execute("SELECT * FROM shopping_offers WHERE id=?", (offer_id,)).fetchone()
            if not offer or (not request.checkout_id and offer["expires_at"] <= time.time()):
                raise OfferError(404, "This offer is no longer available. Search again for the item.")
            route = json.loads(offer["route"])
            if request.delivery and request.delivery.country != route["country"]:
                raise OfferError(422, "Search again in the delivery country before requesting a quote.")
            ref = None
            if request.checkout_id:
                if not checkout or checkout["offer_id"] != offer_id or checkout["quantity"] != request.quantity:
                    raise OfferError(404, "No checkout matches this offer and quantity.")
                latest = db.execute("SELECT * FROM shopping_quote_requests WHERE id=?",
                                    (checkout["request_id"],)).fetchone()
                if not latest["done"]:
                    self.progress(latest)
                if self.view(checkout)["status"] == "expired":
                    raise OfferError(409, "The merchant checkout has expired. Request a new quote.")
                ref = checkout["native_ref"]
                db.execute("UPDATE shopping_checkouts SET request_id=? WHERE id=?", (request_id, checkout_id))
            elif checkout:
                raise OfferError(409, "This request ID belongs to another checkout.")
            elif not route["available"]:
                raise OfferError(409, "The offer was unavailable when it was found. Search again for the item.")
            else:
                db.execute("INSERT INTO shopping_checkouts(id,offer_id,quantity,request_id) VALUES (?,?,?,?)",
                           (checkout_id, offer_id, request.quantity, request_id))
            db.execute("INSERT INTO shopping_quote_requests(id,checkout_id,binding,expires_at) VALUES (?,?,?,?)",
                       (request_id, checkout_id, binding, time.time() + QUOTE_REQUEST_WINDOW))
            return None, route, ref

    def complete(self, request_id, ref, result, expires_at):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("UPDATE shopping_checkouts SET native_ref=?, result=?, expires_at=? WHERE request_id=?",
                       (ref, encode(result), expires_at, request_id))
            db.execute("UPDATE shopping_quote_requests SET done=1 WHERE id=?", (request_id,))

    def fail(self, request_id, status):
        with self.connection() as db:
            db.execute("UPDATE shopping_quote_requests SET error=? WHERE id=?", (status, request_id))
