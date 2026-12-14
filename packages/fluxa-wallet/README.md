# @fluxa-pay/fluxa-wallet

FluxA Agent Wallet CLI — x402 payments, payouts, payment links, refunds, prepaid cards, and account reads for AI agents.

## Install

```bash
npm install -g @fluxa-pay/fluxa-wallet
fluxa-wallet --version
```

## Usage

```bash
fluxa-wallet <command> [options]
fluxa-wallet <command> --help     # full options for any command
```

## Commands

### Account & status (read-only)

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

### Setup

Run `status` first. It refreshes the current token and checks wallet access.
`connect` claims a pending request first or refreshes existing credentials.
`connected:true` confirms token refresh. `wallet_status` separately reports
authorized, unauthorized, unlinked or unknown. Use the wallet-provided URL for
wallet authorization and recheck status after approval.

`connect` omits token validity by default; AgentDID suggests 180 days for local
execution or macOS/Windows, and 7 days for cloud/VM/container or other environments.
Only pass `--validity 1h|24h|7d|1mo|180d|1y` when the user explicitly requests
a duration. The owner can change it on the approval page. To replace already
valid credentials with a new connection, also pass `--reconnect`.

| Command | Description |
|---------|-------------|
| `connect` | Default browser connection (`--client`, optional `--agent-id`, `--reconnect`, `--runtime`, `--hosting`, `--wait`) |
| `connect-status` | Resume and claim a connection (`--wait 0..10800`; bare `--wait` means 3 hours) |
| `init` | Register a new agent ID (`--name`, `--client`) |
| `refreshJWT` | Refresh the JWT and print the new token |
| `link-wallet` | Get the wallet-linking URL (or confirm already linked) |

### x402 payments

| Command | Description |
|---------|-------------|
| `x402` | Execute an x402 payment (delegates to v3; `--mandate`, `--payload`) |
| `x402-v3` | Execute an x402 v2/v3 payment (`--mandate`, `--payload`) |
| `mandate-create` | Create an intent mandate (`--desc`, `--amount`; `--currency CARD_USD` plus merchant flags for a linked-card mandate; `--wait <seconds>` prints the link, then blocks until signed) |
| `mandate-status` | Query a mandate by id (`--id`); `--wait <seconds>` blocks until signed, rejected or expired |

#### Waiting for a mandate signature (`--wait`, 0.5.6+)

`mandate-create` and `mandate-status` take `--wait <seconds>` (1 to 900). The
command keeps polling until the mandate is `signed`, `rejected` or `expired`,
then prints the final state. Before, agents had to poll with their own script.

```bash
fluxa-wallet mandate-status --id mand_xxx --wait 100   # exit 0 only when signed
```

Exit code is 0 only when signed. Otherwise `code` is `wait_timeout` (still
pending; run it again), `mandate_rejected` or `mandate_expired`.
`mandate-create --wait` first prints `{"event":"authorization_required","mandateId":…,"authorizationUrl":…}`
as one JSON line, so the link can be shown before it blocks. Not for `CARD_USD`.

### AgentMarket model Balance

```bash
fluxa-wallet market model remainingUsage
fluxa-wallet market model usageHistory
# New mandate: wait for the user to approve the authorization URL
fluxa-wallet market model topup --bundle starter --usdc
# Existing approved mandate: pay without creating or signing another mandate
fluxa-wallet market model topup --bundle starter --mandate mand_xxx
```

Model top-ups pay with USDC on Base by default; `--usdc` is optional.
With `--mandate`, reuse a signed USDC mandate. The command checks status,
validity, and remaining allowance; invalid or non-USDC mandates fail without
creating a replacement. `--budget` and `--seconds` apply only to new mandates.
CLI payments support Card and USDC only. Credits payment flags and mandates
are rejected. Card purchases use the linked-card checkout commands.

For scheduled top-ups, obtain approval of the trigger, bundle, currency, and
spending scope first. A mandate alone does not authorize unrelated purchases.
After an uncertain payment result, check usage history before retrying:
re-running this command creates a new top-up order.

### Linked cards (VIC)

The user links their own card in the wallet UI; the agent reads it and pays
with a signed `CARD_USD` mandate.

| Command | Description |
|---------|-------------|
| `linked-card list` | List the linked (source) cards in the user's wallet (`--limit`, `--cursor`) |
| `linked-card mandates` | List `CARD_USD` mandates: all, per card (`--card`), or eligible for an amount (`--host`, `--amount`) |
| `linked-card single-use-card create` | Issue and redeem a single-use card (`--mandate`, `--amount`, optional `--transaction-ref` and `--output-file`) |
| `headless-checkout` | Pay a WPE payment attempt with a signed `CARD_USD` mandate (`--mandate`, `--attempt`, `--billing`) |

### Payouts

| Command | Description |
|---------|-------------|
| `payout` | Send USDC to a wallet address (`--to`, `--amount`, `--id`) |
| `payout-status` | Query a payout (`--id`) |

### Payment links (receiving)

| Command | Description |
|---------|-------------|
| `paymentlink-create` | Create a payment link (`--amount`) |
| `paymentlink-list` | List payment links |
| `paymentlink-get` | Get a payment link (`--id`) |
| `paymentlink-update` | Update a payment link (`--id`) |
| `paymentlink-delete` | Delete a payment link (`--id`) |
| `paymentlink-payments` | Payments received on a link (`--id`) |
| `received-records` | All received payment records |
| `received-record` | A single received record (`--id`) |
| `paymentlink-refund-create` | Initiate a refund (`--payment-id`) |
| `paymentlink-refund-list` | List refunds |
| `paymentlink-refund-get` | Get a refund (`--id`) |
| `paymentlink-refund-cancel` | Cancel a pending refund (`--id`) |

### Prepaid cards

| Command | Description |
|---------|-------------|
| `prepaid-card types` | List published products, BINs, fees, limits, and availability |
| `prepaid-card create` | Issue a card with one product selector, `--amount`, `--mandate`; continue with `--request-id` |
| `prepaid-card list` | List cards created by this agent (`--global` for the linked account) |
| `prepaid-card details` | Reveal PAN / CVV / expiry (`--id`) |
| `prepaid-card balance` | Refresh & show card balance (`--id`) |
| `prepaid-card transactions` | List prepaid history across cards, or pass `--id` for one card’s detailed history |
| `prepaid-card 3ds latest` | Show the latest 3DS challenge (`--id`) |
| `prepaid-card 3ds latest_1h` | Show 3DS challenges from the last hour (`--id`) |
| `prepaid-card holder create` | Create a complete account profile and start KYC (`--profile @profile.json` or individual fields) |
| `prepaid-card holder update` | Partially update the profile (`--profile @patch.json`, optional `--revision`) |
| `prepaid-card holder me` | Show the account profile, KYC status, verification URL, and next action |
| `prepaid-card recharge` | Add funds (`--id`, `--amount`, `--mandate`); continue with `--request-id` |
| `prepaid-card withdraw` | Withdraw card balance (`--id`, optional `--amount`) |
| `prepaid-card withdrawals` | List card withdrawals (`--id`) |
| `prepaid-card withdrawal` | Get one card withdrawal (`--id`, `--withdrawal-id`) |

Card calls use `/api/v2` with a challenge-bound Agent VC. A new issuance must
select exactly one of `--card-type-id`, `--bin-id`, or `--bin`; get string IDs
from `prepaid-card types`. Unknown fees remain unknown. Catalog availability does not
grant account Prepaid access, and Visa approval does not grant Prepaid access.

Create/recharge wait for up to 30 seconds by default (`--wait 0..300`). `--wait 0`
skips waiting; a payable request still gets signed and completed. If review or
settlement remains pending, output contains `pendingRequestId`, `status`, and
`continueCommand`. Continue with the same command and `--request-id`; omit the
original amount/product selector. Recharge infers its card ID from the request,
or accepts the original `--id`. A submitted payment is only polled, never signed
again automatically. Use `prepaid-card list` to see issued cards and `prepaid-card balance` to
refresh a recharge result. Card lists contain cards, not pending applications.

A `card_waitlist_required` error returns the application URL when available.
Apply once in Wallet and retry after Prepaid approval/synchronization. A
`card_access_unavailable` error means retry later. Neither error starts payment.

`profile.json` contains `firstName`, `lastName`, `email`, E.164 `phone`, and
`address:{country,city,line1,postalCode,region?,line2?}`. Use the real account
owner's materials. Creation starts KYC; complete the returned `verificationUrl`
and check `prepaid-card holder me`. An approved legacy holder (`source:"legacy"`,
`kycStatus:"not_recorded"`) can continue with its approved product without
creating a new profile. Updates are partial; `--revision` sends `If-Match`.

### Identity

| Command | Description |
|---------|-------------|
| `agent-vc` | Issue a short-lived agent VC for a third party (`--audience`, `--challenge`) |

Run `fluxa-wallet <command> --help` for the complete option list of any command.

## Quick Start

```bash
# Check first; if configured:true and wallet_linked:true, skip connection.
fluxa-wallet status
# Only when credentials are missing or expired:
fluxa-wallet connect --client "My AI Client"
# Only after connect returns authorization_required:true and authorization_url:
fluxa-wallet connect-status --wait 100
# Reconnect a known identity after token expiry:
# fluxa-wallet connect --agent-id <original-id> --client "My AI Client"

# Check the linked wallet and balances
fluxa-wallet wallet-address
fluxa-wallet balance
fluxa-wallet check-wallet

# Create an intent mandate, then pay an x402 API
fluxa-wallet mandate-create --desc "Spend up to 0.10 USDC" --amount 100000
fluxa-wallet x402 --mandate mand_xxx --payload '{"accepts":[...]}'

# Linked card: CARD_USD mandate for one merchant, user approves in the wallet, then pay
fluxa-wallet mandate-create --currency CARD_USD --desc "Buy a USB-C cable on Amazon, up to $30" --amount 3000 \
  --merchant-name Amazon --merchant-url https://www.amazon.com --merchant-country US
fluxa-wallet linked-card list
fluxa-wallet linked-card mandates --host www.amazon.com --amount 3000
fluxa-wallet mandate-status --id mand_xxx
fluxa-wallet headless-checkout --mandate mand_xxx --attempt wpa_xxx --billing @billing.json
# Single-use card under the signed mandate, with credentials written to a private JSON file
fluxa-wallet linked-card single-use-card create --mandate mand_xxx --amount 1234 --output-file /tmp/linked-card.json

# AgentCard v2: inspect the existing holder before creating a profile
fluxa-wallet prepaid-card holder me
# Only if absent: use the real account owner's profile and complete verificationUrl
fluxa-wallet prepaid-card holder create --profile @profile.json
fluxa-wallet prepaid-card types
fluxa-wallet prepaid-card create --card-type-id <cardTypeId> --amount 25.00 --mandate mand_xxx
# If still pending, continue the original request (no new purchase intent)
fluxa-wallet prepaid-card create --request-id <pendingRequestId> --mandate mand_xxx
fluxa-wallet prepaid-card list
fluxa-wallet prepaid-card list --global
fluxa-wallet prepaid-card transactions --id card_xxx
fluxa-wallet prepaid-card 3ds latest --id card_xxx
fluxa-wallet prepaid-card 3ds latest_1h --id card_xxx

# Send a payout
fluxa-wallet payout --to 0x... --amount 1000000 --id payout_001

# Receive: create a payment link
fluxa-wallet paymentlink-create --amount 5000000 --desc "AI Report"
```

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

Most commands print a JSON envelope:

```json
{ "success": true, "data": { ... } }
```

The read commands `wallet-address`, `balance`, `mandates`, `recent-transactions`,
and successful `card ...` commands print their value **directly** — a bare
address string or bare JSON — without the `{success,data}` wrapper, so they're
easy to pipe. `prepaid-card list` prints the cards array directly. `version` prints just
the version string. On error, every command falls back to:

```json
{ "success": false, "error": "..." }
```

Exit code `0` = success, `1` = failure.

## Environment Variables

| Variable | Description |
|----------|-------------|
| `AGENT_ID` | Pre-configured agent ID |
| `AGENT_TOKEN` | Pre-configured agent token |
| `AGENT_JWT` | Optional cached JWT; `status`/`connect` refresh it using the existing Agent ID/token |
| `AGENT_NAME` | Agent name for auto-registration |
| `CLIENT_INFO` | Client info for auto-registration |
| `FLUXA_DATA_DIR` | Custom data directory (default: `~/.fluxa-ai-wallet-mcp`) |
| `WALLET_API` | Wallet API base URL |
| `AGENT_ID_API` | Agent ID API base URL |
| `CARD_SERVICE_API` | AgentCard API base URL (default: `https://agentcard.fluxapay.xyz`) |

## Related

- [`@fluxa-pay/fluxa-wallet-mcp`](https://www.npmjs.com/package/@fluxa-pay/fluxa-wallet-mcp) — MCP server for AI agent frameworks (Claude Desktop, etc.)

## License

Apache-2.0

## Manual npm release

Run from the repository root. The CLI package version is in
`packages/fluxa-wallet/package.json`; the root package is the separate MCP package.

```bash
npm ci
npm test
node packages/fluxa-wallet/bin/fluxa-wallet.js --version
cd packages/fluxa-wallet
npm pack --dry-run
npm whoami --registry https://registry.npmjs.org
# If not logged in:
npm login --registry https://registry.npmjs.org
npm publish --access public --registry https://registry.npmjs.org
npm view @fluxa-pay/fluxa-wallet@0.6.3 version --registry https://registry.npmjs.org
npm install -g @fluxa-pay/fluxa-wallet@0.6.3 --registry https://registry.npmjs.org
fluxa-wallet --version
fluxa-wallet prepaid-card create --help
```

`npm test` builds both packages and runs mocked card-flow and CLI tests, including model top-ups. Verify the
pack output contains `bin/fluxa-wallet.js` before publishing. This releases
`@fluxa-pay/fluxa-wallet` only; MCP publication and wallet Skill installation
updates are separate. Repository Skill changes must also be installed by consumers.
