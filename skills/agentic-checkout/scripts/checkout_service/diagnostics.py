"""Bounded, credential-free diagnostic events for a Browser Proxy attempt."""

import time
from collections.abc import Callable
from enum import StrEnum
from typing import Protocol
from urllib.parse import urlsplit


class Stage(StrEnum):
    ACCEPTED = "accepted"
    INVALID_PAYLOAD = "invalid_payload"
    INVALID_IDEMPOTENCY = "invalid_idempotency"
    INVALID_CHECKOUT_URL = "invalid_checkout_url"
    INVALID_MERCHANT_SCOPE = "invalid_merchant_scope"
    UNSUPPORTED_MERCHANT = "unsupported_merchant"
    INVALID_VAULT_ORIGIN = "invalid_vault_origin"
    INVALID_CALLBACK = "invalid_callback"
    INVALID_REDEEM = "invalid_redeem"
    SANDBOX_STARTED = "sandbox_started"
    WORKER_DISPATCHED = "worker_dispatched"
    WORKER_DISPATCH_UNCONFIRMED = "worker_dispatch_unconfirmed"
    WORKER_STARTED = "worker_started"
    WORKER_ERROR = "worker_error"
    SANDBOX_ERROR = "sandbox_error"
    HOST_RECEIPT_TIMEOUT = "host_receipt_timeout"
    RECOVERY = "recovery"
    RECOVERY_UNAVAILABLE = "recovery_unavailable"
    FINISHED = "finished"
    CALLBACK_RETRY = "callback_retry"
    CALLBACK_ACKNOWLEDGED = "callback_acknowledged"
    CHECKOUT_OPENED = "checkout_opened"
    BUYER_EMAIL_MISSING = "buyer_email_missing"
    BUYER_EMAIL_MISMATCH = "buyer_email_mismatch"
    BUYER_SHIPPING_MODE_MISMATCH = "buyer_shipping_mode_mismatch"
    BUYER_SHIPPING_ADDRESS_MISSING = "buyer_shipping_address_missing"
    BUYER_BILLING_ADDRESS_MISSING = "buyer_billing_address_missing"
    BUYER_BILLING_MODE_MISMATCH = "buyer_billing_mode_mismatch"
    BUYER_OPT_IN_MISMATCH = "buyer_opt_in_mismatch"
    BUYER_FORM_INVALID = "buyer_form_invalid"
    BUYER_FORM_UNAVAILABLE = "buyer_form_unavailable"
    BUYER_STATE_UNREADABLE = "buyer_state_unreadable"
    QUOTE_VERIFIED = "quote_verified"
    REDEEM_STARTED = "redeem_started"
    REDEEMED = "redeemed"
    CARD_FILL_STARTED = "card_fill_started"
    CARD_VERIFIED = "card_verified"
    SUBMIT_CHECK_STARTED = "submit_check_started"
    SUBMIT_CHECK_ERROR = "submit_check_error"
    REVIEW_CLICK_STARTED = "review_click_started"
    REVIEW_CLICK_RETURNED = "review_click_returned"
    REVIEW_CLICK_ERROR = "review_click_error"
    REVIEW_CLICK_TIMEOUT = "review_click_timeout"
    REVIEW_NAVIGATION_TIMEOUT = "review_navigation_timeout"
    REVIEW_NAVIGATION_ERROR = "review_navigation_error"
    REVIEW_UNEXPECTED_ROUTE = "review_unexpected_route"
    REVIEW_REACHED = "review_reached"
    PAY_CLICK_STARTED = "pay_click_started"
    PAY_CLICK_RETURNED = "pay_click_returned"
    PAY_CLICK_ERROR = "pay_click_error"
    PAY_CLICK_TIMEOUT = "pay_click_timeout"
    CHECKOUT_POST_SENT = "checkout_post_sent"
    CHECKOUT_POST_RESPONSE = "checkout_post_response"
    CHECKOUT_POST_FAILED = "checkout_post_failed"
    COMPLETION_IN_PROGRESS = "completion_in_progress"
    RECEIPT_WAIT_EXTENDED = "receipt_wait_extended"
    THREE_DS_AWAITING_CODE = "three_ds_awaiting_code"
    THREE_DS_CODE_SUBMITTED = "three_ds_code_submitted"
    THREE_DS_UNCONFIRMED = "three_ds_unconfirmed"
    THANK_YOU_REACHED = "thank_you_reached"
    CHECKOUT_ROUTE_LEFT = "checkout_route_left"
    MERCHANT_RECEIPT = "merchant_receipt"
    MERCHANT_DECLINE = "merchant_decline"
    RECEIPT_MISMATCH = "receipt_mismatch"
    RECEIPT_READ_ERROR = "receipt_read_error"
    RECEIPT_UNAVAILABLE = "receipt_unavailable"
    MERCHANT_RECEIPT_TIMEOUT = "merchant_receipt_timeout"


MAX_EVENTS = 64
TRACE_PATH = "/tmp/fluxa-checkout-diagnostics.json"
Event = tuple[str, int, int | None]
BUYER_FIELD_LABELS = {
    "first_name": "first name",
    "last_name": "last name",
    "street_address": "street address",
    "extended_address": "address line 2",
    "address_locality": "city",
    "address_region": "state or province",
    "postal_code": "postal code",
    "address_country": "country",
    "phone_number": "phone number",
    "company": "company",
}
IDENTITY_REASONS = {
    Stage.BUYER_EMAIL_MISSING: "The checkout profile has no contact email.",
    Stage.BUYER_EMAIL_MISMATCH: "Shopify did not retain the approved contact email.",
    Stage.BUYER_SHIPPING_MODE_MISMATCH: "Shopify's delivery requirements do not match the approved buyer profile.",
    Stage.BUYER_SHIPPING_ADDRESS_MISSING: "Shopify did not return a single shipping address for verification.",
    Stage.BUYER_BILLING_ADDRESS_MISSING: "Shopify did not return a single billing address for verification.",
    Stage.BUYER_BILLING_MODE_MISMATCH: "The approved billing address option was not selected on the Shopify payment form.",
    Stage.BUYER_OPT_IN_MISMATCH: "The Shopify checkout kept an optional sign-up selected.",
    Stage.BUYER_FORM_INVALID: "The Shopify payment form has a missing or invalid visible field.",
    Stage.BUYER_FORM_UNAVAILABLE: "The browser could not recheck the Shopify payment form.",
    Stage.BUYER_STATE_UNREADABLE: "The browser could not read the Shopify buyer details for verification.",
    **{
        f"buyer_{scope}_address_mismatch.{field}": f"Shopify returned a different {label} for the {scope} address."
        for scope in ("shipping", "billing") for field, label in BUYER_FIELD_LABELS.items()
    },
    **{
        f"buyer_form_invalid.{field}": f"The Shopify payment form marks the {label} field as missing or invalid."
        for field, label in {**BUYER_FIELD_LABELS, "email": "contact email"}.items()
    },
}
STAGES = frozenset(Stage) | frozenset(IDENTITY_REASONS)


class Record(Protocol):
    def __call__(self, stage: str, status: int | None = None) -> None: ...


def event(stage: str, status: int | None = None) -> Event:
    return str(stage), time.time_ns() // 1_000_000, status


def safe_events(raw) -> list[Event]:
    if not isinstance(raw, list) or len(raw) > MAX_EVENTS:
        return []
    events = []
    for item in raw:
        if not isinstance(item, list) or len(item) != 3:
            return []
        name, at_ms, status = item
        if (not isinstance(name, str) or name not in STAGES
                or type(at_ms) is not int or not 0 < at_ms < 10**13
                or (status is not None and (type(status) is not int or not 100 <= status <= 599))):
            return []
        events.append((name, at_ms, status))
    return events


def no_trace(_stage: str, _status: int | None = None) -> None:
    pass


class CheckoutTrace:
    def __init__(self, publish: Callable[[list[Event]], None]):
        self.events: list[Event] = []
        self.publish = publish

    def __call__(self, stage: str, status: int | None = None) -> None:
        if len(self.events) < MAX_EVENTS:
            self.events.append(event(stage, status))
            try:
                self.publish(self.events)
            except OSError:
                pass


def observe_payment_requests(page, checkout_host: str, record: Record) -> None:
    """Observe checkout POSTs during submission without inspecting request data."""
    observed = set()

    def sent(request):
        if len(observed) == 3 or request.method != "POST":
            return
        try:
            target = urlsplit(request.url)
        except ValueError:
            return
        if target.scheme == "https" and target.netloc == checkout_host and target.path.startswith("/checkouts/"):
            observed.add(request)
            record(Stage.CHECKOUT_POST_SENT)

    def responded(response):
        if response.request in observed:
            record(Stage.CHECKOUT_POST_RESPONSE, response.status)

    def failed(request):
        if request in observed:
            record(Stage.CHECKOUT_POST_FAILED)

    page.on("request", sent)
    page.on("response", responded)
    page.on("requestfailed", failed)
