# Linked Card (Visa AgentCard) Payments

Pay a merchant checkout with the **user's own card**, linked once in the FluxA
wallet UI. The user approves a `CARD_USD` mandate scoped to one merchant. The
agent can pay a WPE attempt with `headless-checkout` or issue a single-use card
under the mandate for a checkout that accepts CardVault credentials.

## When to use

- A merchant / Monetize checkout hands you a **payment attempt id** (`wpa_...`)
  and the purchase supports Card. Recommend this route by default unless the
  user has chosen another payment method.
- You need to know which cards the user has linked, or which `CARD_USD`
  mandates you already hold.
- The user authorized a card purchase and the merchant supports single-use
  credentials, for example when entering card details in a browser checkout.

Not for: prepaid agent cards (`fluxa-wallet prepaid-card ...`), x402 API payments
(`mandate-create` with USDC + `x402`).

## Agentic payment token

For Checkout v3, use an authorized card mandate and the buyer's approved maximum in minor units.
For USD 42.50, pass `4250`. Reuse one idempotency key per payment.

```bash
fluxa-wallet agentic-payment-token create --mandate mand_example --amount 4250 --currency USD \
  --idempotency-key order-123 --checkout-url "$CHECKOUT_URL" \
  --output-file ./checkout-123.json
fluxa-wallet agentic-payment-token status --mandate mand_example --payment-id bpp_example
```

1. `agentic-payment-token create` calls `POST /api/mandates/agent/:mandateId/checkout-tokens`.
   Save the returned `paymentId`. The new, owner-only file contains `checkoutToken`
   and the original `checkoutUrl`. If the URL is omitted, the trusted integration
   must supply it when submitting the order. Currency defaults to the mandate currency.
2. Pass the file privately to the trusted Checkout integration and delete it
   after handoff. Keep its contents out of chat, logs and source control. Checkout
   service calls `POST /v1/browser-proxy/tokens/redeem` using its own credentials.
   The Agent JWT cannot redeem a token. Issuing the token alone places no order.
3. `agentic-payment-token status` calls `GET /api/mandates/agent/:mandateId/checkout-payments/:paymentId`.
   Confirm `paymentStatus: submitted` and `merchantOrderId`, then read
   `actualAmountMinor` and `currency`. For a pending or uncertain outcome, keep
   querying the same ID. A failed payment may include `failureCode` and `failureReason`.

If issuance times out, retry with the same key and parameters and a fresh file
path. This can rotate an unused token. A replay after redemption or expiry
returns the current receipt without creating a file. Never submit a second
order to resolve an uncertain result.

## Hard rules

- Present the purchase (merchant, amount, product) in the mandate approval
  request. Send the approval link directly and wait for signing; the signed
  mandate authorizes payments within that scope without another chat confirmation.
- Amounts are **cents**: `2000` = $20.00. `--amount` is the authorization ceiling.
- Scope the mandate to the real merchant: `--merchant-url` must be the merchant's
  HTTPS site and `--merchant-name` the name approved for it on the CardVault side.
- Never ask the user for card numbers. Linking happens in the wallet UI only.

## Flow

```
1. fluxa-wallet linked-card list                          → inspect available cards
   (if none, the mandate approval UI can bind a card; recommend USDC second
    when the user has no usable card, and obtain matching authorization)
2. fluxa-wallet linked-card mandates --host <merchant host> --amount <cents>
   (an eligible signed mandate → skip to step 5)
3. fluxa-wallet mandate-create --currency CARD_USD --desc "..." --amount <cents> \
     --merchant-name Amazon --merchant-url https://www.amazon.com --merchant-country US
   → returns mandateId + approvalUrl
4. Send approvalUrl to the user (see "Opening Authorization URLs" in SKILL.md).
   They pick a linked card and approve. Poll:
   fluxa-wallet mandate-status --id <mandateId>
   until mandate.status is "signed" and mandate.cardvault.canTransact is true
5. fluxa-wallet headless-checkout --mandate <mandateId> --attempt <wpa_...> --billing @billing.json
   → attempt.status + attempt.actionUrl
6. If attempt.actionUrl is present: open it with the user to complete 3-D Secure.
   Then confirm the order on the merchant side.
```

Mandates default to 8 hours of validity (`--seconds` to change).

## Command reference

### `mandate-create --currency CARD_USD`

| Flag | Meaning |
|------|---------|
| `--desc` | What the user is buying. Sent to CardVault as the purpose: max 255 bytes, no line breaks |
| `--amount` | Ceiling in cents (`3000` = $30.00) |
| `--merchant-name` | Merchant name, max 40 bytes. Must match the merchant profile approved on the CardVault side (e.g. `Amazon`) |
| `--merchant-url` | Full HTTPS URL of the merchant site (e.g. `https://www.amazon.com`) |
| `--merchant-country` | 2-letter country code, e.g. `US` |
| `--transaction-ref` | Optional order / transaction reference, max 50 bytes |
| `--ext` | Alternative to the flags above: JSON or `@file.json` with `{ "merchant": { "name", "url", "country_code" }, "transaction_reference_id"? }` |
| `--seconds` | Validity in seconds (default 28800 = 8h) |

Local validation rejects bad input before any call, with the flag name in the
error. The response has `mandateId` and `approvalUrl`. If approval fails with
`MERCHANT_DETAILS_MISMATCH` / `MERCHANT_NOT_AVAILABLE`, the merchant name / URL /
country do not match a profile approved on the CardVault side.

### `linked-card list [--limit <n>] [--cursor <c>]`

Prints `{ cards: [{ id, brand, last4, expMonth, expYear, status }], nextCursor }`.
Use `id` as `--card` below.

### `linked-card mandates [--card <id>] | [--host <host> --amount <cents>]`

- no flags: every `CARD_USD` mandate with status and remaining budget
- `--card`: only mandates approved on that linked card
- `--host --amount`: only signed mandates that can pay that amount now

### `linked-card single-use-card create`

```bash
fluxa-wallet linked-card single-use-card create --mandate mand_xxx --amount 1234
```

Pass a signed VIC `CARD_USD` mandate and the purchase amount in cents. Omit
`--transaction-ref` to generate a reference. Keep the returned reference and
original amount for retries. Each new reference reserves the amount again.

Prefer `--output-file` with a new path. The CLI writes the credential as JSON
with mode `0600` and prints the path and card metadata. Pass the file path to the
authorized consumer and keep the credential out of chat and logs. Without a file
path, stdout includes a `credential` object with `pan`, `exp_month`, `exp_year`,
`dynamic_value`, `dynamic_data_type` and `credential_expires_at`. The current
`dynamic_value` is a DAVV.

### `headless-checkout --mandate <id> --attempt <wpa_...> [--billing <json | @file>]`

`billing` fields: `firstName, lastName, address1, address2, city, state,
country, zip, phone, email`. Result:

```json
{ "success": true, "data": { "mandateId": "mand_...", "attempt": { "attemptId": "wpa_...", "status": "PSP_PENDING", "actionUrl": null }, "nextStep": "..." } }
```

## Errors

| Error | What to do |
|-------|------------|
| `Linked cards are not available for this wallet` | The user's wallet is not enabled for linked cards. Ask them to check the Cards page in the FluxA wallet; do not retry blindly. |
| `card_mandate_not_active` (with `mandateStatus`, `approvalUrl`) | Mandate not signed / disabled / expired. Send `approvalUrl` to the user or create a new mandate. |
| `card_execution_mode_mismatch` | Not a linked-card mandate. Use `linked-card mandates` to pick one. |
| `invalid_attempt_id` | Pass the `wpa_...` id from the merchant checkout. |
| `Invalid CARD_USD mandate: <field> ...` | Fix the flag named in the message. |
