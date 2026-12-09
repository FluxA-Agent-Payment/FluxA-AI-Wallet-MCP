"""Operate Shopify guest payment forms using native controls."""

import re

from playwright.async_api import ElementHandle, Error, Locator, Page

from shopify.security import digits, normalize_text

from .contract import PCI_HOST
from .diagnostics import Record, Stage, no_trace

PAY_BUTTON = 'button#checkout-pay-button[type="submit"]'
FORM = f"form#checkout-one-page-form, form:has({PAY_BUTTON})"
CARD_METHOD = 'input[type="radio"][id$="-creditCards"]'
CARD_FIELDS = {
    "number": "card_number", "expiry": "card_exp",
    "verification_value": "card_cvc", "name": "card_name",
}
FORM_FIELDS = {
    "email": "email", "given-name": "first_name", "family-name": "last_name",
    "street-address": "street_address", "address-line1": "street_address", "address-line2": "extended_address",
    "address-level1": "address_region", "address-level2": "address_locality", "postal-code": "postal_code",
    "country": "address_country", "country-name": "address_country", "tel": "phone_number",
    "tel-national": "phone_number", "organization": "company",
}
TEST_GATEWAY = re.compile(
    r"\b(?:test payment gateway|bogus gateway|(?:payment gateway|store) is in test mode|accepting test orders only)\b",
    re.I,
)
LIVE_PCI_FIELD = """(input, {origin, checkout, field, entry, expected}) => {
    const view = input.ownerDocument.defaultView;
    const location = view?.location;
    if (!input.isConnected || view?.origin !== origin || location.origin !== origin
            || location.ancestorOrigins.length !== 1 || location.ancestorOrigins[0] !== checkout)
        return false;
    if (expected === null) return true;
    if (entry !== null) {
        // Confine the edit and input events to this verified document and pinned control.
        input.focus();
        if (!input.isConnected) return false;
        Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value').set.call(input, entry);
        input.dispatchEvent(new view.InputEvent('input', {bubbles: true, inputType: 'insertText', data: entry}));
        input.dispatchEvent(new view.Event('change', {bubbles: true}));
        input.blur();
    }
    return (field === 'name' ? input.value.trim().replace(/\\s+/g, ' ').toLowerCase()
                             : input.value.replace(/[^0-9]/g, '')) === expected;
}"""
PAYMENT_ACTIONS = {
    "en": ("Pay now", "Review order"),
    "de": ("Jetzt bezahlen", "Bestellung überprüfen"),
    "es": ("Pagar ahora", "Revisar pedido"),
    "fr": ("Payer maintenant", "Vérifier la commande"),
    "it": ("Paga ora", "Controlla ordine"),
    "ja": ("今すぐ支払う", "注文内容の確認"),
    "ko": ("지금 결제", "주문 검토"),
    "nl": ("Nu betalen", "Bestelling controleren"),
    "pt": ("Pagar agora", "Revisar pedido"),
    "zh": ("立即支付", "检查订单"),
    "zh-hant": ("立即付款", "檢閱訂單"),
}


async def form_matches(
    form: Locator, *, delivery: bool, same_address: bool, fill: bool, record: Record = no_trace,
) -> bool:
    if delivery:
        modes = form.locator('input[name="billing_address_selector"][type="radio"]').filter(visible=True)
        checkbox = form.locator('input#billingAddressCheckbox[type="checkbox"]').filter(visible=True)
        checkbox_count = await checkbox.count()
        if await modes.count():
            chosen = modes.and_(form.locator(":checked"))
            suffixes = ("shipping_address", "shipping") if same_address else ("custom_billing_address", "custom")
            if (await chosen.count() != 1
                    or await chosen.get_attribute("id") not in {f"billing_address_selector-{suffix}" for suffix in suffixes}):
                record(Stage.BUYER_BILLING_MODE_MISMATCH)
                return False
        elif checkbox_count != 1:
            record(Stage.BUYER_BILLING_MODE_MISMATCH)
            return False
        if checkbox_count and (checkbox_count != 1 or await checkbox.is_checked() != same_address):
            record(Stage.BUYER_BILLING_MODE_MISMATCH)
            return False
    if not await opt_out(form, fill=fill):
        record(Stage.BUYER_OPT_IN_MISMATCH)
        return False
    invalid_field = await form.evaluate(r"""form => {
        const input = [...form.elements].find(el => el.getClientRects().length
            && ((el.willValidate && !el.validity.valid) || el.getAttribute('aria-invalid') === 'true'));
        return input ? (input.getAttribute('autocomplete') ?? '').trim().toLowerCase().split(/\s+/).at(-1) : null;
    }""")
    if invalid_field is not None:
        field = FORM_FIELDS.get(invalid_field)
        record(f"buyer_form_invalid.{field}" if field else Stage.BUYER_FORM_INVALID)
        return False
    return True


async def opt_out(surface: Page | Locator, *, fill: bool) -> bool:
    opt_ins = surface.locator('input[name="marketing_opt_in"][type="checkbox"]').or_(
        surface.get_by_role("checkbox", name=re.compile(r"^Save my information for a faster checkout$", re.I))
    ).filter(visible=True)
    for control in await opt_ins.all():
        if fill:
            await control.uncheck()
        if await control.is_checked():
            return False
    return True


async def select_card(form: Locator) -> bool:
    method = form.locator(CARD_METHOD).filter(visible=True)
    count = await method.count()
    if count == 0:
        try:
            await form.locator(
                f'iframe[name^="card-fields-number-"][src^="https://{PCI_HOST}/"]'
            ).filter(visible=True).wait_for(timeout=5_000)
            return True
        except Error:
            return False
    if count != 1 or not await method.evaluate("(el) => el.form === el.closest('form')"):
        return False
    await method.check()
    return await method.is_checked()


async def card_control(form: Locator, field: str, *, wait: bool) -> ElementHandle | None:
    owner = form.locator(
        f'iframe[name^="card-fields-{field}-"][src^="https://{PCI_HOST}/"]'
    ).filter(visible=True)
    if wait:
        await owner.wait_for(timeout=5_000)
    if await owner.count() != 1:
        return None
    frame = await (await owner.element_handle()).content_frame()
    if frame is None or not frame.url.startswith(f"https://{PCI_HOST}/"):
        return None
    inputs = frame.locator("input:visible:not([data-honeypot-field])")
    if wait:
        await inputs.wait_for(timeout=5_000)
    if await inputs.count() != 1:
        return None
    control = await inputs.element_handle()
    if await control.is_editable() and frame.url.startswith(f"https://{PCI_HOST}/"):
        return control
    return None


async def blank_card_form(form: Locator) -> bool:
    for field in CARD_FIELDS:
        control = await card_control(form, field, wait=True)
        if not control or (field != "name" and digits(await control.input_value())):
            return False
    return True


async def shows_test_gateway(page: Page) -> bool:
    indicator = page.get_by_text(TEST_GATEWAY).or_(page.get_by_role("img", name=TEST_GATEWAY))
    return bool(await indicator.filter(visible=True).count())


async def card_matches(form: Locator, data: dict, *, fill: bool, checkout_origin: str | None = None) -> bool:
    live_controls = {}
    if checkout_origin:
        binding = {"origin": f"https://{PCI_HOST}", "checkout": checkout_origin}
        for field in CARD_FIELDS:
            control = await card_control(form, field, wait=fill)
            if not control or not await control.evaluate(LIVE_PCI_FIELD, {**binding, "expected": None}):
                return False
            live_controls[field] = control

    for field, name in CARD_FIELDS.items():
        control = live_controls.get(field) if checkout_origin else await card_control(form, field, wait=fill)
        if not control:
            return False
        normalize = normalize_text if field == "name" else digits
        expected = normalize(data[name])
        if not expected:
            return False
        if checkout_origin:
            entry = f"{expected[:2]}/{expected[2:]}" if field == "expiry" else expected
            if not await control.evaluate(LIVE_PCI_FIELD, {
                **binding, "field": field, "entry": entry if fill else None, "expected": expected.lower(),
            }):
                return False
            continue
        if fill:
            entry = expected
            if field == "expiry":
                if len(expected) != 4:
                    return False
                entry = f"{expected[:2]}/{expected[2:]}"
            await control.press("ControlOrMeta+A")
            await control.press("Backspace")
            await control.type(entry, delay=35)
            await control.press("Tab")
        if normalize(await control.input_value()).casefold() != expected.casefold():
            return False
    return True


async def payment_action(form: Locator, currency: str, amount: int) -> tuple[str, Locator] | None:
    button = form.locator(PAY_BUTTON).filter(visible=True)
    if await button.count() != 1:
        return None
    label, action = await button.evaluate(r"""(el, {currency, amount, actions}) => {
        const plain = text => text.replace(/\s+/g, " ").trim();
        const locale = el.ownerDocument.documentElement.lang || "en-US";
        const language = new Intl.Locale(locale).maximize();
        const labels = actions[(language.language + "-" + language.script).toLowerCase()] ?? actions[language.language];
        if (!labels || el.form !== el.closest("form") || el.hasAttribute("formaction")) return ["", null];
        const price = currencyDisplay => {
            const format = Intl.NumberFormat(locale, {style: "currency", currency, currencyDisplay});
            return plain(format.format(amount / 10 ** format.resolvedOptions().maximumFractionDigits));
        };
        const visible = plain(el.innerText);
        const label = plain(el.getAttribute("aria-label") || visible);
        const amounts = ["symbol", "narrowSymbol", "code"].map(price);
        const lower = text => text.toLocaleLowerCase(locale);
        const index = value => labels.findIndex(text => lower(value) === lower(text)
            || amounts.some(price => lower(value) === lower(text + " " + price)));
        const action = index(label);
        return [label, action === index(visible) ? (["pay", "review"][action] ?? null) : null];
    }""", {"currency": currency, "amount": amount, "actions": PAYMENT_ACTIONS})
    if action:
        name = re.compile(r"^" + r"\s+".join(map(re.escape, label.split())) + r"$", re.I)
        return action, button.and_(form.get_by_role("button", name=name))
    return None
