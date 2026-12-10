"""Quote and submit one approved Shopify purchase in the same browser."""

import asyncio
import json
import math
import sys
import time
from collections.abc import Awaitable, Callable
from dataclasses import replace
from hashlib import sha256
from pathlib import Path

from playwright.async_api import Error, Page, async_playwright

from shopify.runtime import build_sensitive_data, normalize_guest_profile, normalize_profile
from shopify.security import digits, looks_like_security_verification

from .buyer import Guest, approved_groups, delivery_options, select_shipping, shipping_method
from .contract import (
    WALLET_PUSH_MODE, PURCHASE_QUOTE_PATH, PURCHASE_SELECTION_PATH, RECEIPT_PATH, RECEIPT_TIMEOUT, SANDBOX_TIMEOUT,
    CheckoutGrant, checkout_identity,
    uses_test_data, validate_approval, validate_selections,
)
from .diagnostics import TRACE_PATH, CheckoutTrace, Record, Stage, no_trace
from .observation import (
    checkout_step, current_route, navigate_shopify_checkout, read_quote, read_shopify_checkout, total_rows, totals_binding,
)
from .one_page import FORM, blank_card_form, form_matches, opt_out, payment_action, select_card, shows_test_gateway
from .preview import resolve_checkout
from .three_ds import complete_challenge
from .vault_redeem import RedemptionFailed, redeem_card
from .worker import (
    MANUAL, CheckoutStopped, PreparedCheckout, approved_checkout, approved_details, check_snapshot, fill_payment, submit_prepared,
    update_guest, write_result,
)


class ShippingChoiceRequired(CheckoutStopped):
    def __init__(self, options: dict):
        super().__init__("shipping_option_required")
        self.options = options


async def prepare_quote(
    page: Page, payload: dict, expires_at: float, request_shipping: Callable[[dict], Awaitable[dict]],
    *, record: Record = no_trace,
) -> tuple[dict, CheckoutGrant, PreparedCheckout]:
    profile, items = payload["profile"], payload.get("items")
    wallet_push = payload.get("card_mode") == WALLET_PUSH_MODE
    requested = payload.get("shipping_options")
    if "payment" in profile:
        raise CheckoutStopped("checkout_unavailable")
    guest = Guest.from_profile(profile, normalize_guest_profile(profile))
    if not guest.email:
        record(Stage.BUYER_EMAIL_MISSING)
        raise CheckoutStopped("identity_incomplete")

    entry_url = payload["checkout_url"]
    resolved = await resolve_checkout(
        page, entry_url, payload["checkout_host"], profile.get("storefront_password"), export_storage=False,
        allow_cart_entry_host=wallet_push,
    )
    if resolved["status"] != "resolved":
        raise CheckoutStopped(resolved["status"])
    checkout_url = resolved["checkout_url"]
    identity = checkout_identity(checkout_url)
    try:
        incoming_identity = checkout_identity(entry_url)
    except ValueError:
        # A cart link receives its checkout token from Shopify's redirect.
        incoming_identity = identity
    if identity != incoming_identity:
        raise CheckoutStopped("checkout_unavailable")
    record(Stage.CHECKOUT_OPENED)
    text = await page.locator("body").inner_text()
    if looks_like_security_verification(text) or MANUAL.search(text):
        raise CheckoutStopped("manual_verification")

    state, _ = await read_shopify_checkout(page)
    if wallet_push:
        cart = read_quote(state) if state else None
        if cart is None:
            raise CheckoutStopped("unsupported_checkout")
        items = cart.items
    validate_selections(items, {} if requested is None else requested)
    scope = {"items": items, "expires_at": expires_at}
    checkout_id = None

    async def snapshot():
        state, _ = await read_shopify_checkout(page)
        return state, check_snapshot(page, identity, state, checkout_id, **scope)

    async def navigate(step):
        current, steps = step
        destination = steps[steps.index(current) + 1]
        await navigate_shopify_checkout(page, destination)
        state, _ = await snapshot()
        if checkout_step(state) != (destination, steps) or current_route(page) != (*identity, destination):
            raise CheckoutStopped("checkout_not_ready")
        return state

    check_snapshot(page, identity, state, **scope)
    checkout_id = state["id"]
    step = checkout_step(state)
    route = step[0] if step else None
    if current_route(page) != (*identity, route) or route == "review":
        raise CheckoutStopped("checkout_not_ready")
    method = shipping_method(state)
    if wallet_push and not method and guest.delivery:
        profile = {**profile, "delivery": {}, "billing": {**profile["billing"], "same_as_delivery": False}}
        guest = Guest.from_profile(profile, normalize_guest_profile(profile))
    if bool(method) != bool(guest.delivery):
        record(Stage.BUYER_SHIPPING_MODE_MISMATCH)
        raise CheckoutStopped("identity_incomplete")
    if not guest.contact_matches(state, method):
        state = await update_guest(page, identity, state, guest, None, record=record, **scope)
    if route == "information":
        if not await opt_out(page, fill=True):
            record(Stage.BUYER_OPT_IN_MISMATCH)
            raise CheckoutStopped("identity_incomplete")
        state = await navigate(step)

    method = shipping_method(state)
    options = delivery_options(method)
    shipping = select_shipping(method, requested, options)
    if shipping is None:
        shipping_route, shipping_step = current_route(page), checkout_step(state)
        requested = await request_shipping(options)
        validate_selections(items, requested)
        state, _ = await snapshot()
        method = shipping_method(state)
        if (current_route(page) != shipping_route or checkout_step(state) != shipping_step
                or not guest.contact_matches(state, method)):
            raise CheckoutStopped("checkout_not_ready")
        options = delivery_options(method)
        shipping = select_shipping(method, requested, options)
        if shipping is None:
            raise ShippingChoiceRequired(options)
    validate_selections(items, shipping)
    groups = approved_groups(method, shipping)
    if groups is None:
        raise ShippingChoiceRequired(options)
    state = await update_guest(page, identity, state, guest, groups, record=record, **scope)
    step = checkout_step(state)
    if step and step[0] == "shipping":
        state = await navigate(step)
    step = checkout_step(state)
    payment_route = (*identity, "payment" if step else None)
    if current_route(page) != payment_route or (step and step[0] != "payment"):
        raise CheckoutStopped("checkout_not_ready")

    form = page.locator(FORM).filter(visible=True)
    try:
        await form.wait_for()
        if wallet_push and await shows_test_gateway(page):
            raise CheckoutStopped("payment_method_unavailable")
        if not await select_card(form) or not await blank_card_form(form):
            raise CheckoutStopped("payment_method_unavailable")
    except Error as exc:
        raise CheckoutStopped("unsupported_checkout") from exc

    state, _ = await snapshot()
    if not guest.matches(state, shipping_method(state)):
        state = await update_guest(page, identity, state, guest, groups, record=record, **scope)
    if not await form_matches(
        form, delivery=bool(guest.delivery), same_address=guest.same_as_delivery, fill=True, record=record,
    ):
        raise CheckoutStopped("identity_incomplete")
    state, observed = await snapshot()
    approved_details(state, guest, shipping, record=record)
    step = checkout_step(state)
    if (current_route(page) != payment_route or (step and step[0] != "payment")
            or state["status"] not in {"incomplete", "ready_for_complete"}
            or any(field.get("required") and field.get("value") in (None, "") for field in state.get("declared_fields", []))
            or any(message.get("severity", "").startswith("requires_buyer_") or message.get("severity") == "unrecoverable"
                   or (state["status"] == "incomplete" and message.get("type") == "error"
                       and message.get("path") != "$.payment")
                   for message in state.get("messages", []))):
        raise CheckoutStopped("checkout_not_ready")
    grant = CheckoutGrant(checkout_url, items, observed.total, observed.currency, expires_at, shipping)
    validate_approval(grant)
    action = await payment_action(form, observed.currency, observed.total)
    if action is None:
        raise CheckoutStopped("unsupported_checkout")
    kind, button = action
    if step and (("review" in step[1]) != (kind == "review")):
        raise CheckoutStopped("checkout_not_ready")
    rows = total_rows(state)
    prepared = PreparedCheckout(button, kind, checkout_id, guest, payment_route, totals_binding(rows))
    quote = {
        "currency": observed.currency, "minor_units": observed.total, "totals": rows,
        "shipping_options": shipping, "expires_at": expires_at,
    }
    if any(options.values()):
        quote["delivery_options"] = options
    return {
        "status": "quoted", "checkout_digest": sha256(identity[1].encode()).hexdigest(),
        "checkout_id_digest": sha256(checkout_id.encode()).hexdigest(), "quote": quote,
    }, grant, prepared


async def run_wallet_checkout(page: Page, payload: dict, *, record: Record = no_trace, read_code=None) -> dict:
    """Execute the approved Wallet push against the native Shopify payment page."""
    expires_at = payload["expires_at"]

    async def shipping_required(options):
        raise ShippingChoiceRequired(options)

    try:
        async with asyncio.timeout(expires_at - time.time()):
            _, grant, quoted = await prepare_quote(page, payload, expires_at, shipping_required, record=record)
            identity = checkout_identity(grant.checkout_url)
            state, observed = await approved_checkout(page, grant, identity, quoted.checkout_id)
            approved_details(state, quoted.guest, grant.shipping_options, record=record)
            actual = observed.total
            if observed.currency != payload["currency"]:
                return {"status": "aborted", "failure_code": "CURRENCY_MISMATCH"}
            if actual > payload["expected_amount_minor"]:
                return {"status": "aborted", "failure_code": "AMOUNT_EXCEEDED", "actual_amount_minor": actual}
            if (current_route(page) != quoted.route or actual != grant.total_minor_units
                    or observed.currency != grant.currency or totals_binding(total_rows(state)) != quoted.totals):
                return {"status": "aborted", "failure_code": "TOTAL_MISMATCH"}
            record(Stage.QUOTE_VERIFIED)
            record(Stage.REDEEM_STARTED)
            data, credential_expiry = await redeem_card(payload["redeem_url"], payload["vault_host"], payload["cardholder_name"])
            record(Stage.REDEEMED)
            grant = replace(grant, expires_at=min(expires_at, credential_expiry))
            form = page.locator(FORM).filter(visible=True)
            record(Stage.CARD_FILL_STARTED)
            status, prepared = await fill_payment(
                page, grant, identity, quoted.guest, quoted.checkout_id, form, data, quoted.route,
                quoted=quoted, live_card=True, record=record,
            )
    except (CheckoutStopped, RedemptionFailed) as exc:
        return {"status": "aborted", "failure_code": str(exc).upper()}
    except TimeoutError:
        return {"status": "aborted", "failure_code": "REDEEM_EXPIRED"}
    except (AttributeError, Error, KeyError, TypeError, ValueError):
        return {"status": "aborted", "failure_code": "CHECKOUT_UNAVAILABLE"}

    if prepared:
        record(Stage.CARD_VERIFIED)
        issuer = payload.get("three_ds_issuer")

        async def continue_challenge(deadline):
            return await complete_challenge(page, issuer, read_code, deadline, write_result, record)

        result = await submit_prepared(page, grant, prepared, record=record,
                                       continue_challenge=continue_challenge if issuer and read_code else None)
    else:
        result = {"status": status}
    if result["status"] not in {"submitted", "payment_failed", "reconciliation_required"}:
        result = {"status": "aborted", "failure_code": result["status"].upper()}
    return {**result, "actual_amount_minor": actual}


async def run_purchase(
    page: Page, payload: dict, publish_quote: Callable[[dict], None], read_next: Callable[[], Awaitable[dict | None]],
    *, publish_selection: Callable[[dict], None],
) -> dict | None:
    publish_result = publish_quote

    async def request_shipping(options: dict) -> dict:
        nonlocal publish_result
        publish_quote({
            "status": "requires_action", "reason": "shipping_option_required", "delivery_options": options,
            "selection_expires_at": expires_at,
        })
        publish_result = publish_selection
        selection = await read_next()
        if selection is None:
            raise CheckoutStopped("approval_expired")
        if not isinstance(selection, dict) or selection.keys() != {"shipping_options"}:
            raise ShippingChoiceRequired(options)
        return selection["shipping_options"]

    try:
        hard_deadline = payload["expires_at"]
        if type(hard_deadline) not in (int, float) or not math.isfinite(hard_deadline):
            raise ValueError("Invalid purchase launch.")
        expires_at = min(hard_deadline, time.time() + SANDBOX_TIMEOUT) - RECEIPT_TIMEOUT - 5
        if expires_at <= time.time():
            raise CheckoutStopped("approval_expired")
        async with asyncio.timeout(expires_at - time.time()):
            result, grant, quoted = await prepare_quote(page, payload, expires_at, request_shipping)
    except ShippingChoiceRequired as exc:
        publish_result({"status": "requires_action", "reason": str(exc), "delivery_options": exc.options})
        return None
    except CheckoutStopped as exc:
        publish_result({"status": str(exc)})
        return None
    except TimeoutError:
        publish_result({"status": "approval_expired"})
        return None
    except (AttributeError, Error, KeyError, TypeError, ValueError):
        publish_result({"status": "checkout_unavailable"})
        return None

    publish_result(result)
    try:
        async with asyncio.timeout(expires_at - time.time()):
            approval = await read_next()
        if approval is None or time.time() >= expires_at:
            return {"status": "approval_expired"}
        payment = {key: approval["payment"][key] for key in ("card_number", "exp", "cvc", "name")}
        data = build_sensitive_data(normalize_profile({**payload["profile"], "payment": payment}, require_postal=False))
        if (not uses_test_data(approval["gateway"], quoted.guest.email, data["card_number"])
                or len(digits(data["card_exp"])) != 4 or len(digits(data["card_cvc"])) not in (3, 4)
                or not data["card_name"]):
            return {"status": "test_data_required"}
    except TimeoutError:
        return {"status": "approval_expired"}
    except (AttributeError, KeyError, TypeError, ValueError):
        return {"status": "test_data_required"}

    identity = checkout_identity(grant.checkout_url)
    form = page.locator(FORM).filter(visible=True)
    try:
        async with asyncio.timeout(grant.expires_at - time.time()):
            text = await page.locator("body").inner_text()
            if looks_like_security_verification(text) or MANUAL.search(text):
                return {"status": "manual_verification"}
            status, prepared = await fill_payment(
                page, grant, identity, quoted.guest, quoted.checkout_id, form, data, quoted.route,
                quoted=quoted,
            )
    except TimeoutError:
        return {"status": "approval_expired"}
    except Error:
        return {"status": "checkout_unavailable"}
    return await submit_prepared(page, grant, prepared) if prepared else {"status": status}


async def read_message(stream: asyncio.StreamReader) -> dict | None:
    line = await stream.readline()
    return json.loads(line) if line else None


async def main() -> None:
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=64 * 1024)
    transport, _ = await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
    record: Record = no_trace
    try:
        payload = await read_message(reader)
        wallet_push = payload.get("card_mode") == WALLET_PUSH_MODE
        if wallet_push:
            record = CheckoutTrace(lambda events: write_result(TRACE_PATH, {"events": events}))
            record(Stage.WORKER_STARTED)
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(args=["--disable-quic", "--enable-features=WebMCP"])
            try:
                page = await browser.new_page(locale="en-US", service_workers="block", accept_downloads=False)
                page.set_default_timeout(5_000)
                if wallet_push:
                    receipt = await run_wallet_checkout(page, payload, record=record, read_code=lambda: read_message(reader))
                else:
                    receipt = await run_purchase(
                        page, payload, lambda result: write_result(PURCHASE_QUOTE_PATH, result), lambda: read_message(reader),
                        publish_selection=lambda result: write_result(PURCHASE_SELECTION_PATH, result),
                    )
                if receipt is not None:
                    write_result(RECEIPT_PATH, receipt)
            finally:
                try:
                    await browser.close()
                except Error:
                    pass
    except Exception:
        if record is no_trace:
            raise
        record(Stage.WORKER_ERROR)
        if not Path(RECEIPT_PATH).is_file():
            write_result(RECEIPT_PATH, {"status": "reconciliation_required"})
    finally:
        transport.close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception:
        quote = Path(PURCHASE_QUOTE_PATH)
        if not quote.is_file():
            write_result(PURCHASE_QUOTE_PATH, {"status": "checkout_unavailable"})
        elif (json.loads(quote.read_bytes())["status"] == "requires_action"
              and not Path(PURCHASE_SELECTION_PATH).is_file()):
            write_result(PURCHASE_SELECTION_PATH, {"status": "checkout_unavailable"})
        elif not Path(RECEIPT_PATH).is_file():
            write_result(RECEIPT_PATH, {"status": "reconciliation_required"})
