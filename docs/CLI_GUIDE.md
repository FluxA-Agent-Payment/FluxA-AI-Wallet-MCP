# FluxA Wallet CLI Guide for AI Agents

This guide explains how to use the FluxA Wallet CLI tool (`fluxa-wallet`) to perform wallet operations.

## Quick Start

```bash
# Install the CLI globally
npm install -g @fluxa-pay/fluxa-wallet

# Run commands
fluxa-wallet <command> [options]
```

## Commands Overview

Run `fluxa-wallet <command> --help` for the full option list of any command.

**Account & status (read-only)**

| Command | Description |
|---------|-------------|
| `status` | Local agent configuration status |
| `wallet-address` | Linked user's wallet address (prints the address) |
| `balance` | Linked wallet balances — USDC / XRP / credits |
| `mandates` | List mandates with limit / spent / remaining |
| `transactions` | This agent’s transaction history across USDC, XRP, credits, linked cards and prepaid cards |
| `linked-card transactions` | This agent’s Visa payment attempts across linked cards |
| `mandate transactions --id <mandate_id>` | Mandate budget and activity |
| `recent-transactions` | Recent transactions — USDC / XRP / credits spends (`--limit`, 1-100) |
| `check-wallet` | Whether the agent is linked to a user's wallet |
| `version` | Print the CLI version (also `--version`, `-v`) |

**Setup**

| Command | Description |
|---------|-------------|
| `init` | Register a new agent ID (`--name`, `--client`) |
| `refreshJWT` | Refresh the JWT and print the new token |
| `link-wallet` | Get the wallet-linking URL (or confirm already linked) |

**Payments & payouts**

| Command | Description |
|---------|-------------|
| `mandate-create` | Create an intent mandate (`--desc`, `--amount`; `--currency CARD_USD` plus merchant flags for a linked-card mandate; `--wait <seconds>` prints the link, then blocks until signed) |
| `mandate-status` | Query a mandate by id (`--id`); `--wait <seconds>` blocks until signed, rejected or expired |
| `x402` / `x402-v3` | Execute an x402 payment (`--mandate`, `--payload`) |
| `linked-card list` | List the linked (source) cards in the user's wallet (`--limit`, `--cursor`) |
| `linked-card mandates` | List `CARD_USD` mandates: all, per card (`--card`), or eligible for an amount (`--host`, `--amount`) |
| `linked-card single-use-card create` | Issue and redeem a single-use card (`--mandate`, `--amount`, optional `--transaction-ref` and `--output-file`) |
| `headless-checkout` | Pay a WPE payment attempt with a signed `CARD_USD` mandate (`--mandate`, `--attempt`, `--billing`) |
| `payout` | Send USDC to a wallet address (`--to`, `--amount`, `--id`) |
| `payout-status` | Query a payout (`--id`) |

**Receiving — payment links, records & refunds**

| Command | Description |
|---------|-------------|
| `paymentlink-create` / `-list` / `-get` / `-update` / `-delete` | Manage payment links |
| `paymentlink-payments` | Payments received on a link (`--id`) |
| `received-records` / `received-record` | List / get received payment records |
| `paymentlink-refund-create` / `-list` / `-get` / `-cancel` | Manage refunds |

**Prepaid cards & identity**

| Command | Description |
|---------|-------------|
| `prepaid-card holder create` / `update` / `me` | Create/update an account KYC profile and inspect verification |
| `prepaid-card types` / `create` / `list` / `details` / `balance` | Choose products, issue, and inspect virtual cards |
| `prepaid-card transactions` / `prepaid-card 3ds latest` / `prepaid-card 3ds latest_1h` | Inspect card transactions and 3DS challenges |
| `prepaid-card recharge` / `withdraw` / `withdrawals` / `withdrawal` | Add funds and withdraw card balance |
| `agent-vc` | Issue a short-lived agent VC for a third party (`--audience`, `--challenge`) |
| `help` | Show usage information |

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

## Checkout shipping address

```bash
fluxa-wallet shipping-address get
fluxa-wallet shipping-address set --file shipping.json
# Or read the same JSON from standard input
fluxa-wallet shipping-address set --file - < shipping.json
```

The linked wallet must have checkout access. `get` returns the effective
`profile` and its `source` (`agent` or `account_default`). Both are null
when no shipping address has been saved. Treat this output as private.

Use `set` with the full contact email and delivery address confirmed by the user.
It replaces only this agent's override. Other agents and the account default
stay unchanged. The result is `{"saved":true,"source":"agent"}`.
To restore inheritance, the wallet owner can select **Reset to account default**
in **AI Agents → Shipping Address**.

Example input for `shipping.json` (optional delivery fields are `address2`, `province` and `phone`).

```json
{
  "email": "alex@example.com",
  "delivery": {
    "first_name": "Alex",
    "last_name": "Tan",
    "address1": "123 Market St",
    "city": "San Francisco",
    "province": "CA",
    "postal_code": "94105",
    "country_code": "US"
  }
}
```

## Query transaction history

```bash
fluxa-wallet transactions --limit 20
fluxa-wallet linked-card transactions --status failed
fluxa-wallet prepaid-card transactions --from 2026-11-01T00:00:00Z
fluxa-wallet mandate transactions --id mand_xxx
fluxa-wallet prepaid-card transactions --id card_xxx --type refund --page 2
```

Agent and mandate feeds accept `--status` (all, completed, pending, failed),
`--from` (inclusive), `--to` (exclusive), `--limit` (default 20, max 100), and
`--cursor`. Use ISO-8601 timestamps with a timezone. Each command prints the
page directly as JSON. Reuse `pagination.nextCursor` with the same command, ID
and filters to continue, including when a filtered page has zero items.
Agent feeds include `sources`: an unavailable source or partial prepaid coverage
means the history is incomplete. Mandate pages include the budget under `mandate`.

For linked cards, `displayStatus: authorized` describes the authorization stage.
Use `linked-card mandates --card <card_id>` to find a source card’s mandates,
then read each mandate’s activity. A single prepaid card uses the card service’s
existing page-number options (`--page`, `--limit` up to 50) and returns
`transactions`, `pageNum`, `pageSize`, and `total`.

## Output Format

Most commands output a JSON envelope to stdout:

```json
{
  "success": true,
  "data": { ... }
}
```

The read commands `wallet-address`, `balance`, `mandates`, `recent-transactions`,
and successful `card ...` commands print their value **directly** — a bare
address string or bare JSON — without the `{success,data}` wrapper, so they pipe
cleanly. `prepaid-card list` prints the cards array directly. `version` prints just the
version string.

On error, every command falls back to the envelope:

```json
{
  "success": false,
  "error": "Error message"
}
```

**Exit codes:** `0` for success, `1` for failure.

---

## Command Details

### 1. Check Status

Check if the agent is configured and ready to use.

```bash
fluxa-wallet status
```

**Output when configured:**
```json
{
  "success": true,
  "data": {
    "configured": true,
    "agent_id": "ag_xxxxxxxxxxxx",
    "has_token": true,
    "has_jwt": true,
    "jwt_expired": false,
    "agent_name": "My AI Agent"
  }
}
```

**Output when not configured:**
```json
{
  "success": true,
  "data": {
    "configured": false,
    "has_registration_info": false
  }
}
```

---

### 2. Initialize Agent

Register a new agent ID with FluxA. This is required before making payments or payouts.

```bash
fluxa-wallet init --name <agent_name> --client <client_info>
```

**Parameters:**
| Parameter | Required | Description |
|-----------|----------|-------------|
| `--name` | Yes | A descriptive name for the agent |
| `--client` | Yes | Client/environment information |

**Example:**
```bash
fluxa-wallet init \
  --name "Claude Assistant Agent" \
  --client "Claude Code CLI on macOS"
```

**Success output:**
```json
{
  "success": true,
  "data": {
    "message": "Agent registered successfully",
    "agent_id": "ag_xxxxxxxxxxxx"
  }
}
```

**Alternative: Use environment variables**
```bash
export AGENT_NAME="Claude Assistant Agent"
export CLIENT_INFO="Claude Code CLI on macOS"
fluxa-wallet init
```

---

### 3. Refresh JWT

Manually refresh an expired JWT and get a new token.

```bash
fluxa-wallet refreshJWT
```

**Success output:**
```json
{
  "success": true,
  "data": {
    "message": "JWT refreshed successfully",
    "agent_id": "ag_xxxxxxxxxxxx",
    "jwt": "eyJhbGciOiJ..."
  }
}
```

> **Note:** Other commands (payout, x402, etc.) auto-refresh the JWT before each call. Use `refreshJWT` when you need the new token explicitly (e.g., for external scripts or debugging).

---

### 4. Create Payout

Send funds to a recipient address. Requires agent to be initialized first.

```bash
fluxa-wallet payout --to <address> --amount <amount> --id <payout_id>
```

**Parameters:**
| Parameter | Required | Default | Description |
|-----------|----------|---------|-------------|
| `--to` | Yes | - | Recipient wallet address (0x...) |
| `--amount` | Yes | - | Amount in smallest units (e.g., 1000000 = 1 USDC) |
| `--id` | Yes | - | Unique payout ID for idempotency |
| `--network` | No | `base` | Network name |
| `--asset` | No | USDC address | Token contract address |

**Example:**
```bash
# Send 1 USDC (1000000 in smallest units)
fluxa-wallet payout \
  --to "0x1234567890abcdef1234567890abcdef12345678" \
  --amount "1000000" \
  --id "payout_unique_001"
```

**Success output:**
```json
{
  "success": true,
  "data": {
    "payoutId": "payout_unique_001",
    "status": "pending_authorization",
    "txHash": null,
    "approvalUrl": "https://wallet.fluxapay.xyz/approve/...",
    "expiresAt": 1700000000
  }
}
```

**Important notes:**
- Amount is in **smallest units**: 1 USDC = 1,000,000 (6 decimals)
- The `--id` must be unique for each payout (used for idempotency)
- Status `pending_authorization` means user approval is needed via `approvalUrl`

---

### 4. Query Payout Status

Check the current status of a payout.

```bash
fluxa-wallet payout-status --id <payout_id>
```

**Example:**
```bash
fluxa-wallet payout-status --id "payout_unique_001"
```

**Output:**
```json
{
  "success": true,
  "data": {
    "payoutId": "payout_unique_001",
    "status": "succeeded",
    "txHash": "0xabcdef..."
  }
}
```

**Possible status values:**
| Status | Description |
|--------|-------------|
| `pending_authorization` | Waiting for user approval |
| `processing` | Transaction is being processed |
| `succeeded` | Payout completed successfully |
| `failed` | Payout failed |
| `expired` | Authorization expired |

---

### 5. Generate x402 Payment Header

Generate an x402 payment authorization header for HTTP requests to paid APIs.

```bash
fluxa-wallet x402 --payload '<json>'
```

**Example:**
```bash
fluxa-wallet x402 --payload '{
  "x402Version": 1,
  "accepts": [{
    "scheme": "exact",
    "network": "base",
    "maxAmountRequired": "100000",
    "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "payTo": "0xRecipientAddress...",
    "resource": "https://api.example.com/paid-endpoint",
    "description": "API call payment",
    "mimeType": "application/json",
    "maxTimeoutSeconds": 60,
    "extra": {
      "name": "USD Coin",
      "version": "2"
    }
  }]
}'
```

**Output:**
```json
{
  "success": true,
  "data": {
    "X-PAYMENT": "base64-encoded-payment-header..."
  }
}
```

**Usage with curl:**
```bash
# Get the payment header
PAYMENT=$(fluxa-wallet x402 --payload '...' | jq -r '.data["X-PAYMENT"]')

# Make the paid API request
curl -H "X-PAYMENT: $PAYMENT" https://api.example.com/paid-endpoint
```

---

### 6. Account & Read Commands

These read the agent's own account state. They print their value **directly** (no
`{success,data}` wrapper) so they're easy to pipe.

```bash
# Linked user's wallet address — prints just the address
fluxa-wallet wallet-address
# 0xe63E151504DA0a1b07a31a72dbABda6240359893

# Balances — bare JSON object (USDC / XRP / credits; only present currencies shown)
fluxa-wallet balance
# { "usdc": { "available": "4115834", "availableFormatted": "4.115834", ... },
#   "credits": { "availableFormatted": "69.68", ... } }

# Mandates — open/total counts plus per-mandate limit / spent / remaining
fluxa-wallet mandates

# Recent transactions — bare array; USDC / XRP and credits spends. Excludes credit
# top-ups / grants / redeems and received payment-link payments.
fluxa-wallet recent-transactions --limit 50

# CLI payments support Card (CARD_USD) and USDC only; legacy balances/history remain readable.
# CLI version
fluxa-wallet --version    # or: -v, or: fluxa-wallet version
```

> **Auth:** these call `GET /api/agent/self/status` with the agent JWT (auto-refreshed).
> Amounts are atomic-unit strings paired with a `*Formatted` decimal (USDC/XRP: 6
> decimals, credits: 2).

---

### 7. AgentCard Commands

Card-service requests use a short-lived Agent VC automatically. The CLI first
fetches a card-service challenge, issues a VC with `agent-vc`, then calls the
card API. The linked wallet must be present; otherwise card commands return
`agent_not_linked` and you should run `fluxa-wallet link-wallet`.

```bash
# Read the existing profile first; approved legacy holders can keep using it
fluxa-wallet prepaid-card holder me
# Only if absent, create a profile from the real account owner's materials
fluxa-wallet prepaid-card holder create --profile @profile.json
# Complete verificationUrl, then check the KYC status with holder me
fluxa-wallet prepaid-card holder update --profile @patch.json --revision 2

# Cards: default list is current-agent only; --global shows all cards in the linked account
fluxa-wallet prepaid-card list
fluxa-wallet prepaid-card list --global
fluxa-wallet prepaid-card types
fluxa-wallet prepaid-card create --card-type-id <cardTypeId> --amount 25.00 --mandate mand_xxx
# Continue the same issuance after a pending result
fluxa-wallet prepaid-card create --request-id <pendingRequestId> --mandate mand_xxx
fluxa-wallet prepaid-card details --id card_xxx
fluxa-wallet prepaid-card balance --id card_xxx
fluxa-wallet prepaid-card transactions --id card_xxx
fluxa-wallet prepaid-card transactions --id card_xxx --type purchase --limit 10
fluxa-wallet prepaid-card 3ds latest --id card_xxx
fluxa-wallet prepaid-card 3ds latest_1h --id card_xxx

# Add or withdraw funds
fluxa-wallet prepaid-card recharge --id card_xxx --amount 10.00 --mandate mand_xxx
fluxa-wallet prepaid-card recharge --request-id <rechargeRequestId> --mandate mand_xxx
fluxa-wallet prepaid-card withdraw --id card_xxx
fluxa-wallet prepaid-card withdraw --id card_xxx --amount 5.00
fluxa-wallet prepaid-card withdrawals --id card_xxx
fluxa-wallet prepaid-card withdrawal --id card_xxx --withdrawal-id wdr_xxx
```

### Linked cards (VIC)

Linked cards are the user's own cards, linked once in the wallet UI. The user
approves a `CARD_USD` mandate scoped to one merchant. The agent can pay a WPE
attempt (`wpa_...`, issued by merchant checkout) with `headless-checkout`, or
issue a single-use card under the mandate. Amounts are in cents (`2000` = $20.00).

```bash
# 1. Create the mandate (8h validity by default), then send approvalUrl to the user.
#    --merchant-name must match the merchant profile approved on the CardVault side.
fluxa-wallet mandate-create --currency CARD_USD --desc "Buy a USB-C cable on Amazon, up to $30" --amount 3000 \
  --merchant-name Amazon --merchant-url https://www.amazon.com --merchant-country US
# optional: --transaction-ref <order ref>   or   --ext @ext.json  ({ "merchant": {...}, "transaction_reference_id": "..." })

# 2. Wait until mandate.status=signed and mandate.cardvault.canTransact=true
fluxa-wallet mandate-status --id mand_xxx

# 3. Pay the attempt; open attempt.actionUrl with the user if 3-D Secure is required
fluxa-wallet headless-checkout --mandate mand_xxx --attempt wpa_xxx --billing @billing.json

# For a checkout that accepts single-use credentials
fluxa-wallet linked-card single-use-card create --mandate mand_xxx --amount 1234 \
  --transaction-ref order-1 --output-file /tmp/linked-card.json

# Reads
fluxa-wallet linked-card list
fluxa-wallet linked-card mandates
fluxa-wallet linked-card mandates --card <card_id>
fluxa-wallet linked-card mandates --host www.amazon.com --amount 3000
```

`single-use-card create` prints the card ID, reference, amount, merchant and
remaining mandate allowance. Pass `--output-file` to write the credential to a
new file with mode `0600`. Stdout contains the file path and card metadata.
Omit it to get the same fields in the `credential` object on stdout. The
credential fields are `pan`, `exp_month`, `exp_year`, `dynamic_value`,
`dynamic_data_type` and `credential_expires_at`. CardVault currently supplies a
DAVV in `dynamic_value`.

When omitted, `--transaction-ref` is generated and returned. Retry with the
same reference and amount to keep the same card and reservation. After the
credential expires, a new reference issues another card and reserves its amount.

If the wallet answers that linked cards are not available, the user's wallet
is not enabled for linked cards yet; ask them to check the Cards page in the
FluxA wallet.

All AgentCard calls, including the authentication challenge, use `/api/v2`.
`prepaid-card types` returns the published products with string public IDs, BINs, fees,
limits, and availability. New issuance requires exactly one selector:
`--card-type-id`, `--bin-id`, or `--bin`. An ambiguous BIN is rejected; no default
product is substituted. Unknown fee/capability fields remain unknown. Existing
cards can have `cardTypeId:null` and remain visible through the same endpoints.
Transaction filters also accept `deposit` and `withdrawal`.

A profile requires `firstName`, `lastName`, `email`, E.164 `phone`, and
`address:{country,city,line1,postalCode,region?,line2?}`. Provide JSON inline or
with `--profile @file.json`, or individual flags shown by command help. There is
no default country or invented contact information. KYC responses include
`kycStatus`, `verificationUrl`, and `nextAction`. Approved legacy holders with
`source:"legacy"` / `kycStatus:"not_recorded"` may continue with their approved
product without creating a new profile. `prepaid-card holder update` accepts a partial
profile; optional `--revision` sends an `If-Match` revision from `holder me`.

`prepaid-card create` and `prepaid-card recharge` sign the returned x402 request using the
existing mandate-backed signing protocol. AgentCard API version and x402
protocol version are independent. A `pending_cardholder` request is not payable;
the CLI polls that request and only signs when it becomes `pending_payment` with
a payment request. A 202 `payment_submitted` result means settlement is pending.
The background service finishes the work; use `prepaid-card list` to see issued cards
or `prepaid-card balance` for a live recharge result. Card lists do not contain pending
applications.

The commands poll for up to 30 seconds by default. `--wait <seconds>` accepts
0..300; zero skips waiting but still signs/completes an immediately payable
request. Pending output contains the original `pendingRequestId`, `status`, and
`continueCommand`. Continue using `prepaid-card create --request-id ... --mandate ...`
or `prepaid-card recharge --request-id ... --mandate ...`; omit amount/product selectors.
Recharge infers its card from the stored request, or accepts the original `--id`.
Submitted payments are not automatically signed again. Terminal/action-required
states return an error with the request ID. Errors after a request is created
also preserve its ID. Do not repeat initiation as a payment retry.

`403 card_waitlist_required` directs the user to `details.applicationUrl`, or to
Wallet's Agent Cards page if absent. Prepaid approval is required even for
accounts that already hold cards; Visa approval does not grant it. Retry
initiation after approval and access synchronization. `503 card_access_unavailable`
means access could not be checked; retry later. Neither rejection enters signing
or completion. Existing card queries/recharges/withdrawals remain available.

Successful `card ...` commands print card-service business data directly, not a
CLI envelope. For example, `prepaid-card list` prints the cards array, `prepaid-card holder me`
prints the cardholder object, and `prepaid-card withdrawals` prints the withdrawals
array. `prepaid-card 3ds latest` prints the latest challenge object or `null`, while
`prepaid-card 3ds latest_1h` prints the one-hour challenge array. Error output remains
`{ "success": false, "error": "..." }`.

---

## Environment Variables

The CLI supports the following environment variables:

| Variable | Description |
|----------|-------------|
| `AGENT_ID` | Pre-configured agent ID (skips registration) |
| `AGENT_TOKEN` | Pre-configured agent token |
| `AGENT_JWT` | Pre-configured agent JWT |
| `AGENT_NAME` | Agent name for auto-registration |
| `CLIENT_INFO` | Client info for auto-registration |
| `FLUXA_DATA_DIR` | Custom data directory (default: `~/.fluxa-ai-wallet-mcp`) |
| `CARD_SERVICE_API` | AgentCard API base URL (default: `https://agentcard.fluxapay.xyz`) |

**Using pre-configured credentials:**
```bash
export AGENT_ID="ag_xxxxxxxxxxxx"
export AGENT_TOKEN="tok_xxxxxxxxxxxx"
export AGENT_JWT="eyJhbGciOiJ..."

# Now all commands work without initialization
fluxa-wallet payout --to 0x... --amount 1000000 --id pay_001
```

---

## Workflow Examples

### Example 1: First-time Setup and Payout

```bash
# Step 1: Initialize agent
fluxa-wallet init \
  --name "Payment Bot" \
  --client "Automated System v1.0"

# Step 2: Verify status
fluxa-wallet status

# Step 3: Create payout
fluxa-wallet payout \
  --to "0x1234567890abcdef1234567890abcdef12345678" \
  --amount "5000000" \
  --id "order_12345_payout"

# Step 4: Check payout status
fluxa-wallet payout-status --id "order_12345_payout"
```

### Example 2: Scripted Payout with Status Check

```bash
#!/bin/bash

RECIPIENT="0x1234567890abcdef1234567890abcdef12345678"
AMOUNT="1000000"
PAYOUT_ID="payout_$(date +%s)"

# Create payout
RESULT=$(fluxa-wallet payout --to "$RECIPIENT" --amount "$AMOUNT" --id "$PAYOUT_ID")

if echo "$RESULT" | jq -e '.success' > /dev/null; then
  echo "Payout created: $PAYOUT_ID"

  # Poll for completion
  while true; do
    STATUS=$(fluxa-wallet payout-status --id "$PAYOUT_ID" | jq -r '.data.status')
    echo "Status: $STATUS"

    if [ "$STATUS" = "succeeded" ] || [ "$STATUS" = "failed" ]; then
      break
    fi
    sleep 5
  done
else
  echo "Error: $(echo "$RESULT" | jq -r '.error')"
fi
```

### Example 3: Making x402 Paid API Requests

```bash
#!/bin/bash

API_URL="https://api.example.com/paid-endpoint"

# First request - will get 402 Payment Required
RESPONSE=$(curl -s -w "\n%{http_code}" "$API_URL")
HTTP_CODE=$(echo "$RESPONSE" | tail -n1)

if [ "$HTTP_CODE" = "402" ]; then
  # Extract payment requirements from response body
  PAYMENT_REQ=$(echo "$RESPONSE" | head -n -1)

  # Generate payment header
  PAYMENT=$(fluxa-wallet x402 --payload "$PAYMENT_REQ" | jq -r '.data["X-PAYMENT"]')

  # Retry with payment header
  curl -H "X-PAYMENT: $PAYMENT" "$API_URL"
fi
```

---

## Error Handling

Common errors and solutions:

| Error | Cause | Solution |
|-------|-------|----------|
| `Agent not configured` | No agent ID registered | Run `init` command first |
| `JWT refresh failed` | Token expired or invalid | Run `refreshJWT` to get a new JWT, or re-run `init` |
| `Invalid recipient address` | Address not in 0x format | Use valid Ethereum address |
| `Amount must be positive integer` | Invalid amount format | Use smallest units (no decimals) |

---

## Data Storage

The CLI stores configuration in:
- **Default:** `~/.fluxa-ai-wallet-mcp/config.json`
- **Custom:** Set `FLUXA_DATA_DIR` environment variable

Audit logs are stored in:
- `~/.fluxa-ai-wallet-mcp/audit.log`

---

## Security Notes

1. **Never share your `AGENT_TOKEN` or `AGENT_JWT`** - these are credentials
2. The JWT expires periodically - the CLI handles refresh automatically
3. Each `payout_id` should be unique to prevent duplicate payments
4. Always verify recipient addresses before sending payouts
