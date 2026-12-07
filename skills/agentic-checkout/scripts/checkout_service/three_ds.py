"""Submit one Wallet-provided code on an approved issuer challenge form."""

import asyncio
import time
from uuid import uuid4

from playwright.async_api import Error

from .contract import CHALLENGE_CODE, CHALLENGE_PATH
from .diagnostics import Stage

FORM = 'form:visible:has(input[autocomplete="one-time-code"]:visible)'
INPUT = 'input[autocomplete="one-time-code"]:visible'
SUBMIT = 'button[type="submit"]:visible, input[type="submit"]:visible, button:not([type]):visible'
BOUND_FORM = """(input, issuer) => location.origin === issuer
    && input.form === input.closest('form')
    && new URL(input.form.action).origin === issuer"""


async def complete_challenge(page, issuer, read_code, deadline, publish, record):
    """Return None while no recognized prompt exists, otherwise the result of one continuation."""
    forms = []
    for frame in page.frames:
        if frame.url != issuer and not frame.url.startswith(issuer + "/"):
            continue
        form = frame.locator(FORM)
        forms.extend(await form.all())
    if not forms:
        return None
    if len(forms) != 1:
        return False

    form = forms[0]
    field, submit = form.locator(INPUT), form.locator(SUBMIT)
    if await field.count() != 1 or await submit.count() != 1:
        return False
    input_handle = await field.element_handle(timeout=1_000)
    button_handle = await submit.element_handle(timeout=1_000)
    if not await input_handle.evaluate(BOUND_FORM, issuer):
        return False
    challenge_id = uuid4().hex
    remaining = deadline - asyncio.get_running_loop().time()
    if remaining <= 0:
        return False
    publish(CHALLENGE_PATH, {"challengeId": challenge_id, "expiresAt": time.time() + remaining})
    record(Stage.THREE_DS_AWAITING_CODE)
    try:
        async with asyncio.timeout_at(deadline):
            message = await read_code()
            if (not isinstance(message, dict) or message.get("challengeId") != challenge_id
                    or not isinstance(code := message.get("code"), str) or not CHALLENGE_CODE.fullmatch(code)):
                return False
            if not await input_handle.evaluate(BOUND_FORM, issuer):
                return False
            if not await button_handle.evaluate(
                "(button, input) => button.form === input.form && !button.hasAttribute('formaction')", input_handle,
            ):
                return False
            await input_handle.fill(code)
            await button_handle.click(no_wait_after=True)
    except (Error, TimeoutError, ValueError):
        return False
    record(Stage.THREE_DS_CODE_SUBMITTED)
    return True
