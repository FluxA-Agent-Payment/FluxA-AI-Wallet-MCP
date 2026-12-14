#!/usr/bin/env node
/**
 * FluxA Wallet CLI
 * Standalone command-line interface for FluxA Wallet operations
 * Can be bundled into a single file with esbuild for distribution
 */

import { runMarketCommand, topupInitiate, topupFinalize } from './market/client.js';
import {
  registerAgent,
  createPayout,
  getPayoutStatus,
  refreshJWT,
  isJWTExpired,
  extractHost,
  getCurrencyFromAsset,
  createIntentMandate,
  getMandateStatus,
  type MandateStatusResponse,
  requestX402V3Payment,
  createPaymentLink,
  listPaymentLinks,
  getPaymentLink,
  updatePaymentLink,
  deletePaymentLink,
  getPaymentLinkPayments,
  getCardServiceVc,
  listCards,
  listCardTypes,
  getCardRequest,
  initiateCard,
  completeCard,
  getCardDetails,
  getCardBalance,
  listCardTransactions,
  getLatestCard3ds,
  listLatestHourCard3ds,
  createCardholder,
  getCardholder,
  updateCardholder,
  initiateCardRecharge,
  completeCardRecharge,
  requestCardWithdrawal,
  listCardWithdrawals,
  getCardWithdrawal,
  listReceivedPayments,
  getReceivedPayment,
  checkWalletLinked,
  resolveCurrency,
  initiateRefund,
  listRefunds,
  getRefund,
  cancelRefund,
  issueVC,
  getAgentSelfStatus,
  listWalletTransactions,
  type TransactionScope,
  getCheckoutPayment,
  issueCheckoutToken,
  WalletApiError,
  getAgentShippingAddress,
  setAgentShippingAddress,
  listLinkedCards,
  listLinkedCardMandates,
  getEligibleMandates,
  getCardMandate,
  submitHeadlessCheckout,
} from './wallet/client.js';
import { getUsdcMandate, isUsdcPayment, requestCliX402V2Payment as requestX402V2Payment } from './wallet/cliPayment.js';
import { runCardFlow, type PrepaidCardCommandGroup } from './wallet/cardFlow.js';
import { checkoutStatusOptions, checkoutTokenOptions } from './wallet/checkout.js';
import { shippingProfile, type ShippingProfile } from './wallet/shippingAddress.js';
import { cardAmount, cardSelector, cardProfile } from './wallet/cardOptions.js';
import { createSingleUseCard, SingleUseCardError } from './wallet/singleUseCard.js';
import type { CardChargeInitiateResponse } from './wallet/client.js';
import {
  CARD_USD_CURRENCY,
  CardMandateExtError,
  buildCardMandateExtFromFlags,
  hasAnyCardMandateFlag,
  validateCardMandateExt,
  validateCardMandatePurpose,
} from './wallet/cardMandateExt.js';
import {
  getEffectiveAgentId,
  hasAgentId,
  saveAgentId,
  updateJWT,
  getRegistrationInfoFromEnv,
  hasRegistrationInfo,
} from './agent/agentId.js';
import { DATA_ROOT, ensureDataDirs, loadConfig, recordAudit } from './store/store.js';
import { beginConnection, connectionStatus, ConnectionError } from './agent/connect.js';
import { CredentialError, credentialFailure } from './agent/credentialError.js';
import fs from 'node:fs';
import { open, realpath, unlink, type FileHandle } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Default asset configuration
const DEFAULT_NETWORK = 'base';
const DEFAULT_ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'; // USDC on Base

// CLI version, read at runtime from the package.json shipped alongside this file
// (packages/fluxa-wallet/package.json in the published bundle), so a single version
// bump there keeps `fluxa-wallet --version` in sync — no second place to update.
function resolveVersion(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
    return pkg.version || 'unknown';
  } catch {
    return 'unknown';
  }
}
const CLI_VERSION = resolveVersion();

interface CommandResult {
  success: boolean;
  data?: any;
  error?: string;
  code?: string;
  details?: any;
  reconnect_required?: boolean;
  next_command?: string;
  // When set on a successful result, print this string verbatim instead of the
  // {success,data} JSON envelope — for human/agent-facing read commands.
  raw?: string;
}

const HISTORY_OPTIONS = `  --status <status>    all (default), completed, pending, or failed
  --from <timestamp>   Inclusive ISO-8601 start with timezone
  --to <timestamp>     Exclusive ISO-8601 end with timezone
  --limit <n>          Page size, 1–100 (default 20)
  --cursor <cursor>    pagination.nextCursor from the same query and filters`;

function printUsage() {
  console.log(`
FluxA Wallet CLI - Standalone command-line tool for FluxA Wallet operations

USAGE:
  fluxa-wallet <command> [options]

COMMANDS:
  status                    Check agent configuration status
  connect                   Connect/reconnect through browser approval (default setup)
  connect-status            Wait for browser approval and save credentials
  init                      Explicitly register a new standalone Agent ID (legacy)
  refreshJWT                Refresh expired JWT and print new token
  prepaid-card list           List cards created by this agent
  prepaid-card types          List card products, fees, and availability
  prepaid-card create         Issue a funded card
  prepaid-card details        Reveal full card details
  prepaid-card balance        Refresh and query card balance
  prepaid-card transactions   List prepaid activity across cards, or details for --id
  prepaid-card 3ds latest     Show the latest 3DS challenge from the last 24 hours
  prepaid-card 3ds latest_1h  Show 3DS challenges from the last hour
  prepaid-card holder create  Create the account profile and start KYC
  prepaid-card holder update  Update the account profile
  prepaid-card holder me      Show the account cardholder
  prepaid-card recharge       Add funds to an existing card
  prepaid-card withdraw       Withdraw card balance back to the agent wallet
  prepaid-card withdrawals    List withdrawals for a card
  prepaid-card withdrawal     Get one withdrawal for a card
  payout                    Create a payout
  payout-status             Query payout status
  x402                      Generate x402 payment (delegates to x402-v3)
  mandate-create            Create an intent mandate (USDC / CARD_USD linked card)
  mandate-status            Query mandate status
  agentic-payment-token create   Save a one-time payment token to a private file
  agentic-payment-token status   Read payment status, actual amount and merchant order ID
  shipping-address get      Read this agent's effective checkout email and shipping address
  shipping-address set      Save this agent's shipping override from --file <path|->
  linked-card list          List the linked (source) cards in the user's wallet
  linked-card mandates      List CARD_USD mandates (all, per card, or eligible for an amount)
  linked-card single-use-card create   Issue a single-use card under a CARD_USD mandate
  headless-checkout         Pay a WPE attempt with a signed CARD_USD mandate
  x402-v3                   Generate x402 v2/v3 payment with mandate
  paymentlink-create        Create a payment link
  paymentlink-list          List payment links
  paymentlink-get           Get payment link details
  paymentlink-update        Update a payment link
  paymentlink-delete        Delete a payment link
  paymentlink-payments      Get payment records for a payment link
  paymentlink-refund-create Initiate a refund for a payment link payment
  paymentlink-refund-list   List all payment link refunds
  paymentlink-refund-get    Get payment link refund details
  paymentlink-refund-cancel Cancel a pending payment link refund
  received-records          List all received payment records
  received-record           Get a single received payment record detail
  check-wallet              Check if agent is linked to user's wallet
  link-wallet               Get wallet linking URL (or confirm already linked)
  agent-vc                  Issue an agent verifiable credential (VC) for a third party
  wallet-address            Show the linked user's wallet address
  balance                   Show the linked wallet's balances (USDC / XRP / credits)
  mandates                  List the agent's mandates with limit / spent / remaining
  transactions              List transactions across all supported agent sources
  mandate transactions      List one mandate's transactions and budget (--id)
  linked-card transactions  List this agent's linked-card payment attempts
  recent-transactions       List recent transactions (USDC / XRP / credits spends)
  version                   Print the CLI version (also --version, -v)

MARKETPLACE COMMANDS:
  plan-tool-use "<task>"    Recommend the models, APIs and skills for a task
  market search "<q>"       Discover resources (add --models or --vendors to scope)
  market model remainingUsage            Prepaid Balance ($1 = 1 Balance)
  market model topup [--bundle <slug> | --amount <usd>]   Top up the Balance via x402; --mandate <id> reuses an approved budget
  market model usageHistory              Spend and topup history
  market keys [create|update <id>|revoke <id>]   Manage fxa_live_ API keys (Agent VC only)
  market tokenplan list                  Token Plans held: allowance left, days left, id
  market tokenplan key <id>              The provider key for one plan
  market tokenplan usage <id>            What that plan has spent, per model
  market tokenplan models                Which models a plan can call
  market tokenplan buy <plan>            Pay in USDC: prints a checkout link
  market tokenplan order <id>            Whether a purchase settled and its seat is ready
  market tokenplan redeem <code> --yes   Spend a redemption code (one-shot)
  market tokenplan claim <code> --yes    Claim a shared plan code (one-shot)
  market info [topic]       Explain how the marketplace works

OPTIONS FOR 'init':
  --name <name>             Agent name
  --client <info>           Client info description
  (Or set AGENT_NAME, CLIENT_INFO environment variables)

OPTIONS FOR 'payout':
  --to <address>            Recipient address (required)
  --amount <amount>         Amount in smallest units (required)
  --id <payout_id>          Unique payout ID (required)
  --network <network>       Network (default: base)
  --asset <address>         Asset contract address (default: USDC)
  --mandate <mandate_id>    Signed mandate ID for auto-approval (optional)
  --biz-id <biz_id>         External business ID for dedup (optional)
  --description <text>      Human-readable description (optional)

OPTIONS FOR 'prepaid-card list':
  --global                  Show all cards in the linked account, not just this agent's cards

OPTIONS FOR 'prepaid-card create':
  --card-type-id <id>       Public product ID (or use --bin-id / --bin; exactly one)
  --amount <usd>            Initial load in USD (new requests only)
  --mandate <mandate_id>    Mandate ID for x402 payment (required)
  --request-id <id>         Continue the original request; omit amount/selector
  --wait <seconds>          Poll for 0..300 seconds (default: 30)

OPTIONS FOR 'prepaid-card details':
  --id <card_id>            Card ID (required)

OPTIONS FOR 'prepaid-card balance':
  --id <card_id>            Card ID (required)

OPTIONS FOR 'transactions', 'linked-card transactions', 'prepaid-card transactions' (across cards),
and 'mandate transactions' (requires --id <mandate_id>):
${HISTORY_OPTIONS}

OPTIONS FOR 'prepaid-card transactions --id <card_id>':
  --type <type>             purchase | refund | verification | reversal | fee | deposit | withdrawal
  --page <n>                Page number (alias: --page-num)
  --limit <n>               Page size, max 50 (alias: --page-size)
  --start-time <ms>         Start timestamp in milliseconds
  --end-time <ms>           End timestamp in milliseconds

OPTIONS FOR 'prepaid-card 3ds latest':
  --id <card_id>            Card ID (required)

OPTIONS FOR 'prepaid-card 3ds latest_1h':
  --id <card_id>            Card ID (required)

OPTIONS FOR 'prepaid-card holder create':
  --profile <json|@file>    Complete real account profile (or individual flags)
  --first-name <name>       firstName (required)
  --last-name <name>        lastName (required)
  --email <email>           email (required)
  --phone <E.164>           phone (required)
  --country <code>          address.country (required; no default)
  --city <city>             address.city (required)
  --address-line1 <text>    address.line1 (required)
  --postal-code <code>      address.postalCode (required)
  --region <text>           address.region (optional)
  --address-line2 <text>    address.line2 (optional)

OPTIONS FOR 'prepaid-card holder update':
  --profile <json|@file>    Partial profile (or individual flags from create)
  --revision <n>           Current profile revision for If-Match (optional)

OPTIONS FOR 'prepaid-card recharge':
  --id <card_id>            Card ID (required for new requests, inferred on retry)
  --amount <usd>            Recharge amount in USD (new requests only)
  --mandate <mandate_id>    Mandate ID for x402 payment (required)
  --request-id <id>         Continue the original recharge; omit amount
  --wait <seconds>          Poll for 0..300 seconds (default: 30)

OPTIONS FOR 'prepaid-card withdraw':
  --id <card_id>            Card ID (required)
  --amount <usd>            Withdrawal amount in USD (optional; defaults to full remaining balance)

OPTIONS FOR 'prepaid-card withdrawals':
  --id <card_id>            Card ID (required)

OPTIONS FOR 'prepaid-card withdrawal':
  --id <card_id>            Card ID (required)
  --withdrawal-id <id>      Withdrawal ID (required)

OPTIONS FOR 'payout-status':
  --id <payout_id>          Payout ID to query (required)

OPTIONS FOR 'x402':
  --mandate <mandate_id>    Mandate ID (required)
  --payload <json>          Full x402 payment payload as JSON (required)
  (Same as x402-v3 — x402 now delegates to x402-v3)

OPTIONS FOR 'mandate-create':
  --desc <text>             Natural language description (required)
  --amount <amount>         Budget limit in atomic units (required)
  --seconds <duration>      Validity duration in seconds (default: 28800 = 8 hours)
  --category <category>     Category (default: general)
  --currency <currency>     Currency (default: USDC). Supported: USDC, CARD_USD

  --wait <seconds>          Block until signed / rejected / expired (1..900); prints the
                            authorization link as a JSON line first

OPTIONS FOR 'mandate-status':
  --id <mandate_id>         Mandate ID to query (required)
  --wait <seconds>          Block until signed / rejected / expired (1..900). Exit 0 only when signed

OPTIONS FOR 'x402-v3':
  --mandate <mandate_id>    Mandate ID (required)
  --payload <json>          Full x402 payment payload as JSON (required)
                            If payload.x402Version === 2, uses v2 endpoint automatically

OPTIONS FOR 'paymentlink-create':
  --amount <amount>         Amount in smallest units (required)
  --desc <text>             Description
  --resource <content>      Resource content
  --expires <iso8601>       Expiry date (ISO 8601)
  --max-uses <number>       Maximum number of uses
  --network <network>       Network (default: base)

OPTIONS FOR 'paymentlink-list':
  --limit <number>          Max number of results

OPTIONS FOR 'paymentlink-get':
  --id <link_id>            Payment link ID (required)

OPTIONS FOR 'paymentlink-update':
  --id <link_id>            Payment link ID (required)
  --desc <text>             New description
  --resource <content>      New resource content
  --status <status>         Status: active or disabled
  --expires <iso8601>       New expiry date (ISO 8601), "null" to clear
  --max-uses <number>       New max uses, "null" to clear

OPTIONS FOR 'paymentlink-delete':
  --id <link_id>            Payment link ID (required)

OPTIONS FOR 'paymentlink-payments':
  --id <link_id>            Payment link ID (required)
  --limit <number>          Max number of results

OPTIONS FOR 'paymentlink-refund-create':
  --payment-id <id>         Payment record ID to refund (required)
  --amount <amount>         Amount in atomic units (omit for full refund)
  --reason <text>           Reason for refund

OPTIONS FOR 'paymentlink-refund-list':
  --limit <number>          Max number of results (default: 20, max: 100)
  --offset <number>         Pagination offset (default: 0)

OPTIONS FOR 'paymentlink-refund-get':
  --id <refund_id>          Refund ID (required)

OPTIONS FOR 'paymentlink-refund-cancel':
  --id <refund_id>          Refund ID (required)

OPTIONS FOR 'received-records':
  --limit <number>          Max number of results (default: 20, max: 100)
  --offset <number>         Pagination offset (default: 0)

OPTIONS FOR 'received-record':
  --id <payment_id>         Payment record ID (required)

OPTIONS FOR 'balance':
  --network <network>       Network for the USDC balance (default: base)

OPTIONS FOR 'recent-transactions':
  --limit <n>               Number of transactions, 1-100 (default: 20)

OPTIONS FOR 'agent-vc':
  --audience <url>          Third-party audience identifier (required)
  --challenge <text>        Opaque challenge (e.g. user id / nonce), UTF-8 ≤ 4096 bytes (required)
  --ttl <seconds>           Lifetime in seconds, 1..86400 (default: 3600)

ENVIRONMENT VARIABLES:
  AGENT_ID                  Pre-configured agent ID
  AGENT_TOKEN               Pre-configured agent token
  AGENT_JWT                 Pre-configured agent JWT
  AGENT_NAME                Agent name for auto-registration
  CLIENT_INFO               Client info for auto-registration
  FLUXA_DATA_DIR            Custom data directory path

EXAMPLES:
  # Check status
  fluxa-wallet status

  # Connect using an existing identity or create one in the wallet
  fluxa-wallet connect --client "My AI Client"
  fluxa-wallet connect-status --wait 100

  # Explicitly register a new standalone Agent ID (legacy setup)
  fluxa-wallet init --name "My Agent" --client "CLI v1.0"

  # Create payout
  fluxa-wallet payout --to 0x1234...abcd --amount 1000000 --id pay_001

  # List cards
  fluxa-wallet prepaid-card list
  fluxa-wallet prepaid-card list --global

  # Create a real account profile only if absent, then complete its verification URL
  fluxa-wallet prepaid-card holder create --profile @profile.json
  fluxa-wallet prepaid-card holder me

  # Issue a card (requires mandate for x402 payment)
  fluxa-wallet prepaid-card create --card-type-id <cardTypeId> --amount 25.00 --mandate mand_xxxxx

  # Reveal card details
  fluxa-wallet prepaid-card details --id card_xxx
  fluxa-wallet prepaid-card transactions --id card_xxx
  fluxa-wallet prepaid-card 3ds latest --id card_xxx
  fluxa-wallet prepaid-card 3ds latest_1h --id card_xxx

  # Recharge or withdraw a card
  fluxa-wallet prepaid-card recharge --id card_xxx --amount 10.00 --mandate mand_xxxxx
  fluxa-wallet prepaid-card withdraw --id card_xxx

  # Query payout status
  fluxa-wallet payout-status --id pay_001

  # Create intent mandate (x402 v3)
  fluxa-wallet mandate-create --desc "Spend up to 0.1 USDC for API calls" --amount 100000

  # Query mandate status
  fluxa-wallet mandate-status --id mand_xxxxx

  # Create a linked-card (CARD_USD) mandate: up to $30.00 at Amazon
  fluxa-wallet mandate-create --currency CARD_USD --desc "Buy a USB-C cable on Amazon, up to $30" --amount 3000 \\
    --merchant-name Amazon --merchant-url https://www.amazon.com --merchant-country US

  # Linked cards, their mandates, and the credential under one mandate
  fluxa-wallet linked-card list
  fluxa-wallet linked-card mandates --card <card_id>
  fluxa-wallet linked-card mandates --host www.amazon.com --amount 3000
  fluxa-wallet linked-card single-use-card create --mandate mand_xxxxx --amount 1234 --output-file /tmp/linked-card.json

  # Pay a WPE attempt with a signed CARD_USD mandate
  fluxa-wallet headless-checkout --mandate mand_xxxxx --attempt wpa_xxxxx --billing @billing.json

  # Create a payment link
  fluxa-wallet paymentlink-create --amount 1000000 --desc "Test payment"

  # List payment links
  fluxa-wallet paymentlink-list --limit 10

  # Get payment link details
  fluxa-wallet paymentlink-get --id lnk_xxxxx

  # Delete a payment link
  fluxa-wallet paymentlink-delete --id lnk_xxxxx

  # List all received payment records
  fluxa-wallet received-records --limit 10

  # Initiate a full refund for a payment link payment
  fluxa-wallet paymentlink-refund-create --payment-id 42

  # Initiate a partial refund with reason
  fluxa-wallet paymentlink-refund-create --payment-id 42 --amount 500000 --reason "Partial refund"

  # List payment link refunds
  fluxa-wallet paymentlink-refund-list --limit 10

  # Get refund details
  fluxa-wallet paymentlink-refund-get --id 7

  # Cancel a pending refund
  fluxa-wallet paymentlink-refund-cancel --id 7

  # Get a single received payment record
  fluxa-wallet received-record --id 1

  # Issue an agent VC for a third-party service (default TTL 3600s)
  fluxa-wallet agent-vc --audience "https://thirdparty.example.com" --challenge "user-42"

  # VC with 10-minute TTL for a one-off SSO hand-off
  fluxa-wallet agent-vc --audience "https://sso.example.com" --challenge "nonce-abc" --ttl 600

  # Show the linked user's wallet address
  fluxa-wallet wallet-address

  # Show balances (USDC / XRP / credits)
  fluxa-wallet balance

  # List mandates with limit / spent / remaining
  fluxa-wallet mandates

  # List recent transactions (USDC / XRP / credits spends)
  fluxa-wallet recent-transactions --limit 50
`);
}

function parseArgs(args: string[]): { command: string; options: Record<string, string>; positionals: string[]; helpRequested: boolean } {
  // Deprecated alias for scripts that still use the original command name.
  let command = args[0] === 'card' ? 'prepaid-card' : args[0] || 'help';
  const options: Record<string, string> = Object.create(null);
  const positionals: string[] = [];
  let helpRequested = false;
  let optionStartIndex = 1;

  if (command === 'prepaid-card') {
    const subcommand = args[1];
    if (subcommand && !subcommand.startsWith('-')) {
      if (subcommand === 'holder' || subcommand === '3ds') {
        const nestedSubcommand = args[2];
        if (nestedSubcommand && !nestedSubcommand.startsWith('-')) {
          command = `prepaid-card ${subcommand} ${nestedSubcommand}`;
          optionStartIndex = 3;
        } else {
          command = `prepaid-card ${subcommand}`;
          optionStartIndex = 2;
        }
      } else {
        command = `prepaid-card ${subcommand}`;
        optionStartIndex = 2;
      }
    }
  } else if (['mandate', 'linked-card', 'shipping-address', 'agentic-payment-token'].includes(command)) {
    const subcommand = args[1];
    if (subcommand && !subcommand.startsWith('-')) {
      command = `${command} ${subcommand}`;
      optionStartIndex = 2;
      const action = args[2];
      if (command === 'linked-card single-use-card' && action && !action.startsWith('-')) {
        command += ` ${action}`;
        optionStartIndex = 3;
      }
    }
  } else if (command === 'market') {
    // `market model <verb>` and `market keys <verb>` resolve to three-word
    // commands (like `prepaid-card holder <verb>`); `market search` / `market info`
    // stay two-word. Everything after is captured as positionals.
    const sub = args[1];
    if (sub && !sub.startsWith('-')) {
      if (sub === 'model' || sub === 'keys' || sub === 'tokenplan') {
        const nested = args[2];
        if (nested && !nested.startsWith('-')) {
          command = `market ${sub} ${nested}`;
          optionStartIndex = 3;
        } else {
          command = `market ${sub}`;
          optionStartIndex = 2;
        }
      } else {
        command = `market ${sub}`;
        optionStartIndex = 2;
      }
    }
  }

  for (let i = optionStartIndex; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      helpRequested = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const value = args[i + 1];
      if (value && !value.startsWith('--')) {
        options[key] = value;
        i++;
      } else {
        const requiresValue = command.startsWith('agentic-payment-token ') || command === 'shipping-address set' ||
          command === 'linked-card single-use-card create' || command === 'transactions' || command.endsWith(' transactions');
        options[key] = requiresValue ? '' : 'true';
      }
    } else {
      positionals.push(arg);
    }
  }

  return { command, options, positionals, helpRequested };
}

const COMMAND_USAGE: Record<string, string> = {
  'connect': `Usage: fluxa-wallet connect [--client <name>] [--agent-id <id>] [--validity <duration>] [--reconnect] [--wait [seconds]]

Check a pending request first, or refresh the existing token. connected:true confirms AgentDID credentials. Use status to check wallet access.
Known Agent IDs are retained on reconnect and locked in the authorization page.
Without an Agent ID the owner can select an existing identity or create one.
New identity names use --client (default CLIENT_INFO or FluxA CLI), without an edit field.
--runtime local|vm|container|unknown and --hosting local|cloud|unknown describe the execution environment.
Request/link/claim windows default to 10800 seconds (3 hours).
Token validity is omitted by default: the server suggests 180 days for local clients or macOS/Windows, 7 days for cloud/VM/container or other environments.
--validity 1h|24h|7d|1mo|180d|1y is sent only when explicitly supplied; the owner can change it on the page.
No comparison code, no session fields, and no credentials in output.
--reconnect explicitly requests a new token even when credentials are currently valid.
With --wait, print the link event first, then poll (0..10800 seconds; bare --wait means 10800).
Otherwise show the URL, then run fluxa-wallet connect-status --wait 100.`,
  'connect-status': `Usage: fluxa-wallet connect-status [--wait [seconds]]

Poll the pending browser connection and save agent_id/token/jwt atomically.
Default: one poll. --wait accepts 0..10800 seconds; bare --wait means 3 hours.
If pending, show the original link and repeat this command; do not create a new identity.
token_expired/token_revoked means reconnect using the original Agent ID.`,
  'plan-tool-use': `Usage: fluxa-wallet plan-tool-use "<task>"

Recommend the models, APIs and skills for a task. Prints a plan; run the
recommended calls yourself and settle any 402s via the wallet.

Example:
  fluxa-wallet plan-tool-use "scrape a site and summarize it"`,

  'market search': `Usage: fluxa-wallet market search "<query>" [--models | --vendors]

Discover marketplace resources. With no flag, searches APIs, skills and models.

Options:
  --models            Scope to models (with optional query as a vendor filter)
  --vendors           List fundable vendors instead of searching

Examples:
  fluxa-wallet market search "video"
  fluxa-wallet market search --models
  fluxa-wallet market search --vendors`,

  'market model remainingUsage': `Usage: fluxa-wallet market model remainingUsage

The account's prepaid Balance ($1 = 1 Balance). One Balance, spendable at any provider.`,

  'market model topup': `Usage: fluxa-wallet market model topup [--bundle <slug> | --amount <dollars>] [--usdc] [--mandate <id>]

Tops up the Balance with on-chain USDC on Base (the default). With --mandate,
reuses a signed USDC mandate without creating another
or waiting for approval. Otherwise creates a mandate and waits for the user
to approve it. Only spend within the user-approved scope.

Options:
  --bundle <slug>     which tier to buy: mini ($1), starter ($5), mid ($10),
                      pro ($25). Defaults to starter.
  --amount <dollars>  top up any amount instead of a bundle, $1 to $1,000 with
                      up to 2 decimals ($1 = 1 Balance). Cannot be combined with
                      --bundle.
  --usdc              Pay with on-chain USDC on Base (default and only x402 rail).
                      Errors if this deployment does not offer USDC topups.
  --mandate <id>      Reuse an existing signed USDC mandate. Invalid, expired,
                      non-USDC, or insufficient mandates fail without creating
                      a replacement.
  --budget <atomic>   budget for a NEW mandate (default: enough for the bundle).
  --seconds <n>       validity of a NEW mandate (default: 28800 seconds).

--budget and --seconds cannot be combined with --mandate.

Example: fluxa-wallet market model topup --bundle starter --mandate mand_xxx

This command pays in on-chain Base USDC over x402. For Card payments use the
linked-card checkout flow. Full procedure:
https://agentmarket.fluxapay.xyz/marketplace/models/agent-topup.md`,

  'market model usageHistory': `Usage: fluxa-wallet market model usageHistory

Spend and topup history for the account.`,

  'market tokenplan': `Usage: fluxa-wallet market tokenplan <buy <plan> | order <id> | list | key <id> | usage <id> | models | redeem <code> --yes | claim <code> --yes>

A Token Plan is one flat monthly allowance on the provider's own endpoint, as
opposed to per-call Balance on ours. The key these commands return is the
PROVIDER's: it does not authenticate at /llm/{merchant}, and an fxa_live_ key
does not authenticate at the provider.

  buy <plan>        a checkout link to pay for a plan in USDC (lite|standard|advanced)
  order <id>        whether that purchase settled, and whether its seat is ready
  list              plans held, allowance left, days left, and the id the rest take
  key <id>          the provider key and base url for one plan
  usage <id>        what that plan has spent, per model
  models            which models a plan can call
  redeem <code>     spend a redemption code: one person, one plan of their own
  claim <code>      claim a shared code: many people, one plan FluxA already owns

buy charges USDC through a FluxA Wallet payment link. It only CREATES the
link -- the money moves when a human opens it and approves, which is why it
needs no --yes and an agent cannot spend by running it. To pay by card instead,
read https://agentmarket.fluxapay.xyz/marketplace/tokenplans/topup.md.

Options:
  --yes             required by redeem and claim. A code is spent once and
                    cannot be un-spent, and redeeming onto the wrong account
                    cannot be undone. Confirm with the user first.`,

  'market keys': `Usage: fluxa-wallet market keys [list | create | update <id> | revoke <id>]

Manage your fxa_live_ API keys (requires an Agent VC, not a metered key).

Options (create/update):
  --name <name>       Key name
  --limit <Balance>   Spending limit in Balance, $1 = 1 Balance (--limit 0 clears it).
                      --cap is the old name and means the same.

Examples:
  fluxa-wallet market keys create --name ci --limit 50
  fluxa-wallet market keys revoke <id>`,

  'market info': `Usage: fluxa-wallet market info [topic]

Show all marketplace commands, or explain a topic. No authentication required.
Topics: overview (default), balance, auth, pay, keys, models, tokenplan, skills.`,

  status: `Usage: fluxa-wallet status

Check agent configuration status. No options required.

Example:
  fluxa-wallet status`,

  init: `Usage: fluxa-wallet init [options]

Initialize/register agent ID.

Options:
  --name <name>       Agent name (or set AGENT_NAME env var)
  --client <info>     Client info description (or set CLIENT_INFO env var)

Example:
  fluxa-wallet init --name "My Agent" --client "CLI v1.0"`,

  'prepaid-card list': `Usage: fluxa-wallet prepaid-card list [--global]

List cards created by the current authorized agent.

Options:
  --global            Show all cards in the linked account, including cards created by sibling agents.

Example:
  fluxa-wallet prepaid-card list
  fluxa-wallet prepaid-card list --global
  fluxa-wallet prepaid-card transactions --id card_xxx`,

  'prepaid-card types': `Usage: fluxa-wallet prepaid-card types

List published card products, BINs, fees, load limits, and availability.
Use the returned public cardTypeId (not a provider numeric type ID).
Unknown fees/capabilities remain unknown; availability does not grant Prepaid access.`,

  'prepaid-card create': `Usage: fluxa-wallet prepaid-card create --card-type-id <id> --amount <usd> --mandate <id> [--wait <seconds>]
       fluxa-wallet prepaid-card create --request-id <id> --mandate <id> [--wait <seconds>]

Issue a prepaid card using AgentCard v2. Wait for product-holder review before
signing the returned x402 payment. Pending settlement completes in the background.

Options:
  --card-type-id <id>       Public product ID from "prepaid-card types"
  --bin-id <id>             String BIN registry ID (alternative selector)
  --bin <prefix>            BIN prefix (alternative selector; must be unambiguous)
                           Exactly one selector is required for a new request.
  --amount <usd>            Initial load, positive USD decimal (new request only)
  --mandate <id>            Mandate for the returned x402 payment (required)
  --request-id <id>         Continue the original request; omit amount/selectors
  --wait <seconds>          Poll for 0..300 seconds (default: 30; 0 skips waiting)

Examples:
  fluxa-wallet prepaid-card types
  fluxa-wallet prepaid-card create --card-type-id <cardTypeId> --amount 25.00 --mandate mand_xxx
  fluxa-wallet prepaid-card create --request-id <pendingRequestId> --mandate mand_xxx

Use "prepaid-card list" to see issued cards. Do not start another request to retry payment.`,

  'prepaid-card details': `Usage: fluxa-wallet prepaid-card details --id <card_id>

Reveal the full PAN, CVV, and expiry for a specific card.

Options:
  --id <card_id>       Card ID (required)

Example:
  fluxa-wallet prepaid-card details --id card_xxx`,

  'prepaid-card balance': `Usage: fluxa-wallet prepaid-card balance --id <card_id>

Refresh and retrieve the current balance for a specific card.

Options:
  --id <card_id>       Card ID (required)

Example:
  fluxa-wallet prepaid-card balance --id card_xxx`,

  transactions: `Usage: fluxa-wallet transactions [options]

List this agent's transactions across all supported sources. Check sources for
unavailable or partial history. Pass pagination.nextCursor to read the next page.

${HISTORY_OPTIONS}`,
  mandate: 'Usage: fluxa-wallet mandate transactions --id <mandate_id> [options]',
  'mandate transactions': `Usage: fluxa-wallet mandate transactions --id <mandate_id> [options]

Show the mandate budget and a page of its transaction or virtual-card activity.

${HISTORY_OPTIONS}`,
  'linked-card transactions': `Usage: fluxa-wallet linked-card transactions [options]

List this agent's Visa payment attempts across linked cards. The authorized
display status means Visa authorized the attempt. For a source card, use
"linked-card mandates --card <card_id>", then "mandate transactions --id <mandate_id>".

${HISTORY_OPTIONS}`,
  'prepaid-card transactions': `Usage: fluxa-wallet prepaid-card transactions [--id <card_id>] [options]

Across prepaid cards, return items, pagination, and sources.
${HISTORY_OPTIONS}

For one card, return transactions, pageNum, pageSize, and total:
  --id <card_id>           Card ID (required)
  --type <type>            purchase | refund | verification | reversal | fee | deposit | withdrawal
  --page <n>               Page number (alias: --page-num)
  --limit <n>              Page size, max 50 (alias: --page-size)
  --start-time <ms>        Start timestamp in milliseconds
  --end-time <ms>          End timestamp in milliseconds

Examples:
  fluxa-wallet prepaid-card transactions --id card_xxx
  fluxa-wallet prepaid-card transactions --id card_xxx --type purchase --limit 10`,

  'prepaid-card 3ds latest': `Usage: fluxa-wallet prepaid-card 3ds latest --id <card_id>

Show the newest 3DS challenge from the last 24 hours.

Options:
  --id <card_id>       Card ID (required)

Example:
  fluxa-wallet prepaid-card 3ds latest --id card_xxx`,

  'prepaid-card 3ds latest_1h': `Usage: fluxa-wallet prepaid-card 3ds latest_1h --id <card_id>

Show all 3DS challenges from the last hour.

Options:
  --id <card_id>       Card ID (required)

Example:
  fluxa-wallet prepaid-card 3ds latest_1h --id card_xxx`,

  'prepaid-card holder create': `Usage: fluxa-wallet prepaid-card holder create --profile @profile.json
       fluxa-wallet prepaid-card holder create --first-name <name> --last-name <name> --email <email> --phone <E.164> --country <code> --city <city> --address-line1 <address> --postal-code <code>

Create an account profile and start initial KYC. Use the real account owner's
materials. Complete the returned verificationUrl, then check "prepaid-card holder me".
Read the existing profile first; a legacy holder does not require a new profile.

Options:
  --profile <json|@file>    Full profile JSON; exclusive with individual flags
  --first-name <name>      firstName (required)
  --last-name <name>       lastName (required)
  --email <email>          email (required)
  --phone <E.164>          phone, e.g. +14155550123 (required)
  --country <code>         address.country (required; no default)
  --city <city>            address.city (required)
  --address-line1 <text>   address.line1 (required)
  --postal-code <code>     address.postalCode (required)
  --region <region>        address.region (optional)
  --address-line2 <text>   address.line2 (optional)`,

  'prepaid-card holder update': `Usage: fluxa-wallet prepaid-card holder update --profile @patch.json [--revision <n>]

Partially update the account profile using the same profile flags as create.
Supply only the changed fields. --revision sends If-Match with the revision from
"prepaid-card holder me"; on a conflict, fetch the latest profile before retrying.
Name locks and verification transitions are enforced by the service.`,

  'prepaid-card holder me': `Usage: fluxa-wallet prepaid-card holder me

Show the account cardholder and review status.

Example:
  fluxa-wallet prepaid-card holder me`,

  'prepaid-card recharge': `Usage: fluxa-wallet prepaid-card recharge --id <card_id> --amount <usd> --mandate <id> [--wait <seconds>]
       fluxa-wallet prepaid-card recharge --request-id <id> --mandate <id> [--id <card_id>] [--wait <seconds>]

Add funds using the returned x402 payment. Continue a pending recharge using its
original request ID; omit --amount. --id is inferred from the request when available.

Options:
  --id <card_id>            Card ID (required for a new request)
  --amount <usd>            Positive USD decimal (new request only)
  --mandate <id>            Mandate for x402 payment (required)
  --request-id <id>         Continue the same recharge request
  --wait <seconds>          Wait up to 0..300 seconds (default: 30)

Examples:
  fluxa-wallet prepaid-card recharge --id card_xxx --amount 10.00 --mandate mand_xxx
  fluxa-wallet prepaid-card recharge --request-id <pendingRequestId> --mandate mand_xxx

Use "prepaid-card balance" for the live balance once settlement finishes.`,

  'prepaid-card withdraw': `Usage: fluxa-wallet prepaid-card withdraw --id <card_id> [--amount <usd>]

Withdraw card balance back to the requesting agent's linked wallet.

Options:
  --id <card_id>       Card ID (required)
  --amount <usd>       Amount in USD (optional; defaults to full remaining balance)

Example:
  fluxa-wallet prepaid-card withdraw --id card_xxx`,

  'prepaid-card withdrawals': `Usage: fluxa-wallet prepaid-card withdrawals --id <card_id>

List withdrawal records for a card.

Options:
  --id <card_id>       Card ID (required)

Example:
  fluxa-wallet prepaid-card withdrawals --id card_xxx`,

  'prepaid-card withdrawal': `Usage: fluxa-wallet prepaid-card withdrawal --id <card_id> --withdrawal-id <withdrawal_id>

Get one withdrawal record for a card.

Options:
  --id <card_id>              Card ID (required)
  --withdrawal-id <id>        Withdrawal ID (required)

Example:
  fluxa-wallet prepaid-card withdrawal --id card_xxx --withdrawal-id wdr_xxxxx`,

  payout: `Usage: fluxa-wallet payout [options]

Create a payout to send funds to a wallet address.

Options:
  --to <address>         Recipient address (required)
  --amount <amount>      Amount in smallest units (required)
  --id <payout_id>       Unique payout ID / idempotency key (required)
  --network <network>    Network (default: base)
  --asset <address>      Asset contract address (default: USDC on Base)
  --mandate <mandate_id> Signed mandate ID for auto-approval (optional)
                         When provided and budget is sufficient, skips user approval
                         and payout goes directly to 'authorized' state.
  --biz-id <biz_id>      External business ID for dedup (optional)
                         Same biz-id cannot be reused while an active payout exists.
  --description <text>   Human-readable description (optional)

Examples:
  # Standard payout (requires user approval)
  fluxa-wallet payout --to 0x1234...abcd --amount 1000000 --id pay_001

  # Auto-approved payout via mandate
  fluxa-wallet payout --to 0x1234...abcd --amount 1000000 --id pay_002 --mandate mand_xxxxx

  # Payout with business dedup and description
  fluxa-wallet payout --to 0x1234...abcd --amount 1000000 --id pay_003 \\
    --biz-id order_20260416_001 --description "Refund for order #001"`,

  'payout-status': `Usage: fluxa-wallet payout-status --id <payout_id>

Query payout status.

Options:
  --id <payout_id>    Payout ID to query (required)

Example:
  fluxa-wallet payout-status --id pay_001`,

  x402: `Usage: fluxa-wallet x402 --mandate <mandate_id> --payload <json>

Generate x402 payment (delegates to x402-v3).

Options:
  --mandate <mandate_id>  Mandate ID (required)
  --payload <json>        Full x402 payment payload as JSON (required)

Same as x402-v3. If payload.x402Version === 2, uses v2 endpoint automatically.

Example:
  fluxa-wallet x402 --mandate mand_xxx --payload '{"accepts":[{...}]}'`,

  'mandate-create': `Usage: fluxa-wallet mandate-create [options]

Create an intent mandate. USDC mandates are used for x402 v3
payments; CARD_USD mandates authorize a linked (source) card in the user's
wallet for one merchant and support "headless-checkout" and "linked-card
single-use-card create".

Options:
  --desc <text>           Natural language description (required)
  --amount <amount>       Budget limit in atomic units (required; CARD_USD uses cents: 2000 = $20.00)
  --seconds <duration>    Validity duration in seconds (default: 28800 = 8h)
  --category <category>   Category (default: general)
  --currency <currency>   Currency (default: USDC)
  --wait <seconds>        After creating, block until the user signs, rejects, or the
                          link expires (1..900). Prints {"event":"authorization_required",
                          "mandateId","authorizationUrl"} as one JSON line on stdout first,
                          then the final mandate state. Exit 0 only when signed.
                          Not for CARD_USD.

Supported currencies: USDC, CARD_USD
  Aliases accepted: usdc, card, card-usd

CARD_USD options (linked card, VIC rail). Either the three merchant flags or --ext:
  --merchant-name <text>      Merchant name, max 40 bytes; must match the merchant profile
                              approved on the CardVault side (e.g. Amazon)
  --merchant-url <https url>  Merchant site, full HTTPS URL (e.g. https://www.amazon.com)
  --merchant-country <CC>     Merchant country, 2-letter code (e.g. US)
  --transaction-ref <text>    Optional order / transaction reference, max 50 bytes
  --ext <json | @file>        Full intent.ext JSON ({ "merchant": {...}, "transaction_reference_id": "..." })
                              instead of the flags above
  --desc for CARD_USD is sent to CardVault as the purpose: max 255 bytes, no line breaks.

After creation the user must open approvalUrl in the wallet to pick a linked
card and approve. Check readiness with "mandate-status --id <id>". The mandate
must be signed and cardvault.canTransact must be true.

Examples:
  fluxa-wallet mandate-create --desc "Spend up to 0.1 USDC" --amount 100000
  fluxa-wallet mandate-create --currency CARD_USD --desc "Buy a USB-C cable on Amazon, up to $30" --amount 3000 \\\\
    --merchant-name Amazon --merchant-url https://www.amazon.com --merchant-country US
  fluxa-wallet mandate-create --currency CARD_USD --desc "..." --amount 3000 --ext @ext.json`,

  'agentic-payment-token': `Usage: fluxa-wallet agentic-payment-token <create | status> [options]

  create   Issue a one-time token for Checkout service under a signed card mandate.
  status   Look up a payment by its payment ID and mandate ID.

Use "fluxa-wallet agentic-payment-token <command> --help" for options.`,

  'agentic-payment-token create': `Usage: fluxa-wallet agentic-payment-token create --mandate <mand_id> --amount <minor_units> --idempotency-key <key> --output-file <path> [--currency <ISO>] [--checkout-url <https_url>]

Issue a token under an approved card mandate. This does not submit an order.
  --amount            Approved maximum in minor units (USD 12.34 = 1234)
  --idempotency-key   Stable key for one payment (1–128 letters, digits, . _ : -)
  --output-file       New private JSON file for Checkout service (mode 0600)
  --currency          Defaults to the mandate currency
  --checkout-url      Bind to the original HTTPS checkout URL. If omitted, the
                      trusted integration must add it before submission.

Keep paymentId. A retry with identical parameters can rotate an unused token.
If the payment already advanced, only the existing receipt is returned.`,

  'agentic-payment-token status': `Usage: fluxa-wallet agentic-payment-token status --mandate <mand_id> --payment-id <bpp_id>

Read one payment. Check paymentStatus, merchantOrderId and actualAmountMinor.
For reconciliation_required, keep checking the same payment ID.`,

  'shipping-address': `Usage: fluxa-wallet shipping-address <get | set --file <path|->>
Run "fluxa-wallet shipping-address set --help" for the JSON format.`,

  'shipping-address get': `Usage: fluxa-wallet shipping-address get

Read this agent's checkout email and shipping address. The source is agent,
account_default, or null if no profile exists. Output contains personal data.`,

  'shipping-address set': `Usage: fluxa-wallet shipping-address set --file <path|->

Replace this agent's checkout email and shipping address. Other agents and the
account default are unchanged. Use --file - to read JSON from standard input.
Optional delivery fields: address2, province, phone.

Example file:
  {"email":"alex@example.com","delivery":{"first_name":"Alex","last_name":"Tan",
   "address1":"123 Market St","city":"San Francisco","postal_code":"94105","country_code":"US"}}`,

  'linked-card list': `Usage: fluxa-wallet linked-card list [--limit <n>] [--cursor <cursor>]

List the linked (source) cards in the user's wallet: id, brand, last4, expiry,
status. Cards are linked by the user in the wallet UI; the agent only reads them.

Options:
  --limit <n>         Page size
  --cursor <cursor>   Continue from a previous page's nextCursor

Example:
  fluxa-wallet linked-card list
  fluxa-wallet linked-card transactions --status failed`,

  'linked-card mandates': `Usage: fluxa-wallet linked-card mandates [--card <card_id>] [--host <host> --amount <cents>]

List CARD_USD mandates held by this agent.

  (no flags)                All CARD_USD mandates with status and remaining budget
  --card <card_id>          Only mandates approved on that linked card
  --host <host> --amount <n> Only signed mandates that can pay <n> cents right now (eligibility check)

Examples:
  fluxa-wallet linked-card mandates
  fluxa-wallet linked-card mandates --card 550e8400-e29b-41d4-a716-446655440003
  fluxa-wallet linked-card mandates --host www.amazon.com --amount 3000`,

  'linked-card single-use-card': `Usage: fluxa-wallet linked-card single-use-card create [options]

Issue and redeem a single-use card. See "linked-card single-use-card create --help".`,

  'linked-card single-use-card create': `Usage: fluxa-wallet linked-card single-use-card create --mandate <mandate_id> --amount <cents> [--transaction-ref <ref>] [--output-file <path>]

Issue and redeem a single-use card under a signed VIC CARD_USD mandate.
Use the same transaction reference and amount to retry.

  --mandate <mandate_id>    Signed VIC CARD_USD mandate (required)
  --amount <cents>         Positive integer in cents (required)
  --transaction-ref <ref>  Order identifier, generated when omitted
  --output-file <path>     Create a private JSON file with the credential and print
                          only card metadata and the file path to stdout

Example:
  fluxa-wallet linked-card single-use-card create --mandate mand_xxx --amount 1234 --output-file /tmp/linked-card.json`,

  'headless-checkout': `Usage: fluxa-wallet headless-checkout --mandate <mandate_id> --attempt <attempt_id> [--billing <json | @file>]

Pay a WPE payment attempt with a signed CARD_USD (linked card) mandate. The
attempt id (wpa_...) comes from the merchant / Monetize checkout; the mandate
must be signed, enabled, and inside its validity window.

Options:
  --mandate <mandate_id>   CARD_USD mandate id (required)
  --attempt <attempt_id>   WPE payment attempt id, wpa_... (required)
  --billing <json | @file> Billing contact: firstName, lastName, address1, city, state, country, zip, phone

Output: attempt.status and attempt.actionUrl. When actionUrl is present, show
it to the user so they can complete 3-D Secure; then re-check the order on the
merchant side.

Example:
  fluxa-wallet headless-checkout --mandate mand_xxxxx --attempt wpa_xxxxx --billing @billing.json`,

  'mandate-status': `Usage: fluxa-wallet mandate-status --id <mandate_id> [--wait <seconds>]

Query mandate status.

Options:
  --id <mandate_id>   Mandate ID to query (required). Use --id, NOT --mandate.
  --wait <seconds>    Block until the mandate is signed, rejected or expired
                      (1..900), then print the final state. Exit 0 only when
                      signed; code "wait_timeout" if time runs out.

Examples:
  fluxa-wallet mandate-status --id mand_xxxxxxxxxxxxx
  fluxa-wallet mandate-status --id mand_xxxxxxxxxxxxx --wait 100`,

  'x402-v3': `Usage: fluxa-wallet x402-v3 --mandate <mandate_id> --payload <json>

Generate x402 v2/v3 payment using an intent mandate.

Options:
  --mandate <mandate_id>  Mandate ID (required)
  --payload <json>        Complete HTTP 402 response body (required, must include accepts array)

If payload.x402Version === 2, the command routes to the v2 endpoint
(POST /api/v2/payment/x402-payment) and passes the payload as paymentRequest.
Otherwise, the existing v3 logic is used.

The command automatically matches the accepts entry to the mandate's currency.

Examples:
  # v3 payment
  fluxa-wallet x402-v3 --mandate mand_xxx --payload '{"accepts":[{...}]}'

  # v2 payment (auto-detected by x402Version)
  fluxa-wallet x402-v3 --mandate mand_xxx --payload '{"x402Version":2,"resource":{"url":"https://...","description":"...","mimeType":"application/json"},"accepts":[{...}]}'`,

  'paymentlink-create': `Usage: fluxa-wallet paymentlink-create [options]

Create a payment link.

Options:
  --amount <amount>     Amount in smallest units (required)
  --desc <text>         Description
  --resource <content>  Resource content
  --expires <iso8601>   Expiry date (ISO 8601)
  --max-uses <number>   Maximum number of uses
  --network <network>   Network (default: base)

Example:
  fluxa-wallet paymentlink-create --amount 1000000 --desc "Test payment"`,

  'paymentlink-list': `Usage: fluxa-wallet paymentlink-list [options]

List payment links.

Options:
  --limit <number>    Max number of results

Example:
  fluxa-wallet paymentlink-list --limit 10`,

  'paymentlink-get': `Usage: fluxa-wallet paymentlink-get --id <link_id>

Get payment link details.

Options:
  --id <link_id>      Payment link ID (required)

Example:
  fluxa-wallet paymentlink-get --id lnk_xxxxx`,

  'paymentlink-update': `Usage: fluxa-wallet paymentlink-update --id <link_id> [options]

Update a payment link.

Options:
  --id <link_id>        Payment link ID (required)
  --desc <text>         New description
  --resource <content>  New resource content
  --status <status>     Status: active or disabled
  --expires <iso8601>   New expiry date (ISO 8601), "null" to clear
  --max-uses <number>   New max uses, "null" to clear

Example:
  fluxa-wallet paymentlink-update --id lnk_xxx --status disabled`,

  'paymentlink-delete': `Usage: fluxa-wallet paymentlink-delete --id <link_id>

Delete a payment link.

Options:
  --id <link_id>      Payment link ID (required)

Example:
  fluxa-wallet paymentlink-delete --id lnk_xxxxx`,

  'paymentlink-payments': `Usage: fluxa-wallet paymentlink-payments --id <link_id> [options]

Get payment records for a payment link.

Options:
  --id <link_id>      Payment link ID (required)
  --limit <number>    Max number of results

Example:
  fluxa-wallet paymentlink-payments --id lnk_xxxxx --limit 10`,

  'received-records': `Usage: fluxa-wallet received-records [options]

List all received payment records across all payment links.

Options:
  --limit <number>    Max number of results (default: 20, max: 100)
  --offset <number>   Pagination offset (default: 0)

Example:
  fluxa-wallet received-records --limit 10 --offset 0`,

  'received-record': `Usage: fluxa-wallet received-record --id <payment_id>

Get a single received payment record detail.

Options:
  --id <payment_id>   Payment record ID (required)

Example:
  fluxa-wallet received-record --id 1`,

  'paymentlink-refund-create': `Usage: fluxa-wallet paymentlink-refund-create --payment-id <id> [options]

Initiate a refund for a settled payment link payment.

Options:
  --payment-id <id>     Payment record ID to refund (required)
  --amount <amount>     Amount in atomic units (omit for full refund)
  --reason <text>       Reason for refund

Examples:
  fluxa-wallet paymentlink-refund-create --payment-id 42
  fluxa-wallet paymentlink-refund-create --payment-id 42 --amount 500000 --reason "Partial refund"`,

  'paymentlink-refund-list': `Usage: fluxa-wallet paymentlink-refund-list [options]

List all payment link refunds.

Options:
  --limit <number>    Max number of results (default: 20, max: 100)
  --offset <number>   Pagination offset (default: 0)

Example:
  fluxa-wallet paymentlink-refund-list --limit 10`,

  'paymentlink-refund-get': `Usage: fluxa-wallet paymentlink-refund-get --id <refund_id>

Get details of a single payment link refund.

Options:
  --id <refund_id>    Refund ID (required)

Example:
  fluxa-wallet paymentlink-refund-get --id 7`,

  'paymentlink-refund-cancel': `Usage: fluxa-wallet paymentlink-refund-cancel --id <refund_id>

Cancel a pending payment link refund.

Options:
  --id <refund_id>    Refund ID (required)

Example:
  fluxa-wallet paymentlink-refund-cancel --id 7`,

  'check-wallet': `Usage: fluxa-wallet check-wallet

Check if the agent is linked to a user's wallet.

No options required.

Example:
  fluxa-wallet check-wallet`,

  'link-wallet': `Usage: fluxa-wallet link-wallet

Get the wallet linking URL if not linked, or confirm already linked.

No options required.

Example:
  fluxa-wallet link-wallet`,

  'agent-vc': `Usage: fluxa-wallet agent-vc --audience <url> --challenge <text> [--ttl <seconds>]

Issue an agent verifiable credential (VC) scoped to a third-party audience.
The VC is signed with the same RS256 key as the login JWT but carries
header typ="agent-vc" and payload.aud=<audience>, so it cannot be used
to call protected FluxA endpoints. Third parties verify locally via JWKS.

Options:
  --audience <url>     Third-party audience identifier (required)
  --challenge <text>   Opaque challenge bound into the VC, UTF-8 ≤ 4096 bytes (required)
  --ttl <seconds>      Lifetime in seconds, 1..86400 (default: 3600)

Examples:
  fluxa-wallet agent-vc --audience "https://thirdparty.example.com" --challenge "user-42"
  fluxa-wallet agent-vc --audience "https://sso.example.com" --challenge "nonce-abc" --ttl 600`,

  'wallet-address': `Usage: fluxa-wallet wallet-address

Show the linked user's wallet address.

No options required.

Example:
  fluxa-wallet wallet-address`,

  balance: `Usage: fluxa-wallet balance [options]

Show the linked wallet's balances (USDC / XRP / credits). Each amount is an
atomic-unit string with a *Formatted decimal companion.

Options:
  --network <network>   Network for the USDC balance (default: base)

Examples:
  fluxa-wallet balance
  fluxa-wallet balance --network base`,

  mandates: `Usage: fluxa-wallet mandates

List the agent's intent mandates with per-mandate limit / spent / remaining,
plus open and total counts. Use this to check spending authority before paying.

No options required.

Example:
  fluxa-wallet mandates`,

  'recent-transactions': `Usage: fluxa-wallet recent-transactions [options]

List the agent's recent transactions (most recent first): USDC / XRP and
credits spends. Excludes credit top-ups / grants / redeems and received
payment-link payments.

Options:
  --limit <n>   Number of transactions, 1-100 (default: 20)

Examples:
  fluxa-wallet recent-transactions
  fluxa-wallet recent-transactions --limit 50`,
};

function output(result: CommandResult) {
  if (result.success && result.raw !== undefined) {
    console.log(result.raw);
    return;
  }
  console.log(JSON.stringify(result, null, 2));
}

function rawJson(data: any): CommandResult {
  return {
    success: true,
    raw: JSON.stringify(data, null, 2),
  };
}

/**
 * Ensure valid JWT, refreshing if needed
 */
async function ensureValidJWT(): Promise<{ agent_id: string; jwt: string } | null> {
  const agentConfig = getEffectiveAgentId();
  if (!agentConfig) {
    return null;
  }

  let jwt = agentConfig.jwt;

  // Check if JWT needs refresh
  if (isJWTExpired(jwt)) {
    jwt = await refreshJWT(agentConfig.agent_id, agentConfig.token);
    updateJWT(jwt);
  }

  return { agent_id: agentConfig.agent_id, jwt };
}

async function ensureCardServiceAuth(): Promise<{ agent_id: string; jwt: string; cardToken: string } | null> {
  const auth = await ensureValidJWT();
  if (!auth) return null;
  const cardToken = await getCardServiceVc(auth.jwt);
  return { ...auth, cardToken };
}

function apiErrorCode(err: any): string | undefined {
  const details = err?.details;
  if (details && typeof details === 'object' && typeof details.code === 'string') return details.code;
  return typeof err?.code === 'string' ? err.code : undefined;
}

function apiErrorDetails(err: any): any {
  const details = err?.details;
  if (details && typeof details === 'object' && 'details' in details) return details.details;
  return undefined;
}

function cardErrorHint(code?: string): string | undefined {
  switch (code) {
    case 'agent_not_linked':
      return 'Run "fluxa-wallet link-wallet", complete wallet linking, then retry.';
    case 'cardholder_required':
      return 'Run "fluxa-wallet prepaid-card holder me" first; create a profile with "prepaid-card holder create --profile @profile.json" only if absent.';
    case 'cardholder_not_approved':
      return 'Run "fluxa-wallet prepaid-card holder me" to check the holder review status, then retry when approved.';
    case 'card_waitlist_required':
      return 'Apply for Prepaid access in the Wallet Agent Cards page, then retry after approval and access synchronization. Visa approval does not grant Prepaid access.';
    case 'card_access_unavailable':
      return 'Prepaid access could not be checked; retry later.';
    case 'card_type_selector_required':
    case 'card_type_selector_invalid':
    case 'card_type_ambiguous':
    case 'card_type_not_found':
    case 'card_type_unavailable':
      return 'Run "fluxa-wallet prepaid-card types" and select one available product with --card-type-id, --bin-id, or --bin.';
    case 'revision_conflict':
      return 'Run "fluxa-wallet prepaid-card holder me" and retry with the current revision.';
    case 'recharge_in_progress':
      return 'A recharge is already active for this card; wait for it to finish before starting another.';
    case 'withdrawal_in_progress':
      return 'A withdrawal is already active for this card; wait for it to finish before starting another.';
    case 'payment_payer_mismatch':
      return 'The payment was signed from a different wallet than this agent account; check the linked wallet and mandate.';
    default:
      return undefined;
  }
}

function commandError(err: any, fallback: string): CommandResult {
  const code = apiErrorCode(err);
  const details = apiErrorDetails(err);
  const hint = cardErrorHint(code);
  const applicationUrl = code === 'card_waitlist_required' && typeof details?.applicationUrl === 'string'
    ? ` Apply here: ${details.applicationUrl}` : '';
  const base = (err?.message || fallback) + applicationUrl;
  return {
    success: false,
    error: hint ? `${base} ${hint}` : base,
    ...(code ? { code } : {}),
    ...(details !== undefined ? { details } : {}),
  };
}

function extractPaymentPayloadB64(result: any): string | null {
  return (
    result?.paymentPayloadB64 ||
    result?.xPaymentB64 ||
    result?.data?.paymentPayloadB64 ||
    result?.data?.xPaymentB64 ||
    null
  );
}

async function signPaymentRequestWithMandate(
  paymentRequest: any,
  mandateId: string
): Promise<string> {
  if (!paymentRequest || typeof paymentRequest !== 'object') {
    throw new Error('Invalid payment request from card service');
  }
  // Holder review can outlast the login JWT's original refresh buffer.
  const auth = await ensureValidJWT();
  if (!auth) throw new Error('Wallet is not connected. Run "connect" first.');
  const jwt = auth.jwt;

  if (paymentRequest.x402Version === 2) {
    const signed = await requestX402V2Payment({ mandateId, paymentRequest }, jwt);
    const payloadB64 = extractPaymentPayloadB64(signed);
    if (signed.status && signed.status !== 'ok') {
      throw new Error(signed.message || 'x402 v2 payment signing failed');
    }
    if (!payloadB64) {
      throw new Error('x402 v2 payment signing returned no paymentPayloadB64');
    }
    return payloadB64;
  }

  const accepts = paymentRequest.accepts;
  if (!Array.isArray(accepts) || accepts.length === 0) {
    throw new Error('Invalid payment request: missing accepts array');
  }

  await getUsdcMandate(mandateId, jwt);
  const mandateCurrency = 'USDC';

  const accept = accepts.find((a: any) => {
    if (!isUsdcPayment(a)) return false;
    const currency = getCurrencyFromAsset(a.asset || DEFAULT_ASSET, a.network || DEFAULT_NETWORK);
    return currency === mandateCurrency;
  });

  if (!accept) {
    const availableCurrencies = accepts.map((a: any) =>
      getCurrencyFromAsset(a.asset || DEFAULT_ASSET, a.network || DEFAULT_NETWORK)
    );
    throw new Error(
      `No accepts entry matches mandate currency "${mandateCurrency}". Available currencies in accepts: [${availableCurrencies.join(', ')}]`
    );
  }

  const result = await requestX402V3Payment(
    {
      mandateId,
      scheme: accept.scheme || 'exact',
      network: accept.network || DEFAULT_NETWORK,
      amount: accept.maxAmountRequired || '0',
      currency: getCurrencyFromAsset(accept.asset || DEFAULT_ASSET, accept.network || DEFAULT_NETWORK),
      assetAddress: accept.asset || DEFAULT_ASSET,
      payTo: accept.payTo,
      host: extractHost(accept.resource || ''),
      resource: accept.resource || '',
      description: accept.description || '',
      tokenName: accept.extra?.name || 'USD Coin',
      tokenVersion: accept.extra?.version || '2',
      validityWindowSeconds: accept.maxTimeoutSeconds || 60,
    },
    jwt
  );

  const payloadB64 = extractPaymentPayloadB64(result);
  if (result.status !== 'ok') {
    throw new Error(result.message || 'x402 payment signing failed');
  }
  if (!payloadB64) {
    throw new Error('x402 payment signing returned no payment payload');
  }
  return payloadB64;
}

// Command handlers

async function cmdStatus(): Promise<CommandResult> {
  let agentConfig = getEffectiveAgentId();
  const regInfo = getRegistrationInfoFromEnv();

  if (agentConfig?.agent_id && agentConfig.token) {
    updateJWT(await refreshJWT(agentConfig.agent_id, agentConfig.token));
    agentConfig = getEffectiveAgentId()!;
    const data: any = {
      configured: true,
      connected: true,
      agent_id: agentConfig.agent_id,
      has_token: !!agentConfig.token,
      has_jwt: !!agentConfig.jwt,
      jwt_expired: isJWTExpired(agentConfig.jwt),
      agent_name: agentConfig.agent_name,
    };

    try {
      const wallet = await checkWalletLinked(agentConfig.jwt, agentConfig.agent_name);
      data.wallet_linked = wallet.linked;
      data.wallet_status = wallet.status;
      if (wallet.linkUrl) data.authorization_url = wallet.linkUrl;
    } catch {
      data.wallet_linked = null;
      data.wallet_status = 'unknown';
    }

    return { success: true, data };
  }

  return {
    success: true,
    data: {
      configured: false,
      has_registration_info: !!regInfo,
    },
  };
}

async function cmdInit(options: Record<string, string>): Promise<CommandResult> {
  // Check if already configured
  if (hasAgentId()) {
    const agentConfig = getEffectiveAgentId();
    return {
      success: true,
      data: {
        message: 'Agent ID already configured',
        agent_id: agentConfig?.agent_id,
      },
    };
  }

  // Get registration info from options or env
  const agentName = options.name || process.env.AGENT_NAME;
  const clientInfo = options.client || process.env.CLIENT_INFO;

  if (!agentName || !clientInfo) {
    return {
      success: false,
      error: 'Missing required parameters: --name, --client (or set AGENT_NAME, CLIENT_INFO)',
    };
  }

  try {
    const result = await registerAgent({ agent_name: agentName, client_info: clientInfo });

    // Save to config
    saveAgentId({
      agent_id: result.agent_id,
      token: result.token,
      jwt: result.jwt,
      agent_name: agentName,
      client_info: clientInfo,
    });

    await recordAudit({
      event: 'agent_registered',
      agent_id: result.agent_id,
    });

    return {
      success: true,
      data: {
        message: 'Agent registered successfully',
        agent_id: result.agent_id,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Registration failed',
    };
  }
}

async function cmdRefresh(): Promise<CommandResult> {
  const agentConfig = getEffectiveAgentId();
  if (!agentConfig) {
    return {
      success: false,
      error: 'Wallet is not connected. Run "connect" first.',
    };
  }

  try {
    const newJWT = await refreshJWT(agentConfig.agent_id, agentConfig.token);
    updateJWT(newJWT);

    await recordAudit({
      event: 'jwt_refreshed',
      agent_id: agentConfig.agent_id,
    });

    return {
      success: true,
      data: {
        message: 'JWT refreshed successfully',
        agent_id: agentConfig.agent_id,
        jwt: newJWT,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      ...credentialFailure(err, agentConfig.agent_id),
    };
  }
}

async function cmdCardList(options: Record<string, string> = {}): Promise<CommandResult> {
  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const includeGlobal = options.global === 'true';
    const result = await listCards(auth.cardToken, { global: includeGlobal });

    await recordAudit({
      event: 'card_list',
      count: result.cardCount,
      scope: includeGlobal ? 'account' : 'agent',
    });

    return rawJson(result.cards || []);
  } catch (err: any) {
    return commandError(err, 'Card list failed');
  }
}

async function cmdCardTypes(): Promise<CommandResult> {
  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
    const result = await listCardTypes(auth.cardToken);
    return rawJson(result.cardTypes);
  } catch (err: any) {
    return commandError(err, 'Card product lookup failed');
  }
}

function cardWaitSeconds(options: Record<string, string>): number {
  const value = options.wait ?? '30';
  if (!/^\d+$/.test(value) || Number(value) > 300) throw new Error('--wait must be an integer in [0, 300] seconds');
  return Number(value);
}

function cardPendingOutput(
  request: CardChargeInitiateResponse,
  command: 'create' | 'recharge',
  commandGroup: PrepaidCardCommandGroup,
) {
  const { paymentRequest: _paymentRequest, ...state } = request;
  return {
    ...state,
    continueCommand: `fluxa-wallet ${commandGroup} ${command} --request-id ${request.pendingRequestId} --mandate <mandate_id>`,
  };
}

async function cmdCardCreate(options: Record<string, string>, commandGroup: PrepaidCardCommandGroup): Promise<CommandResult> {
  const mandateId = options.mandate;
  try {
    if (!mandateId || mandateId === 'true') throw new Error('Missing required parameter: --mandate');
    const requestId = options['request-id'];
    if (requestId === 'true') throw new Error('--request-id requires a value');
    if (requestId && ['amount', 'card-type-id', 'bin-id', 'bin'].some(key => options[key] !== undefined)) {
      throw new Error('--request-id continues the original product and amount; omit --amount, --card-type-id, --bin-id, --bin');
    }
    const amountUsd = requestId ? undefined : cardAmount(options.amount || '');
    const selector = requestId ? undefined : cardSelector(options);
    const waitSeconds = cardWaitSeconds(options);
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const { request } = await runCardFlow({ requestId, requestType: 'issue', waitSeconds, commandGroup }, {
      initiate: () => initiateCard({ amountUsd: amountUsd!, ...selector! }, auth.cardToken),
      getRequest: id => getCardRequest(id, auth.cardToken),
      sign: paymentRequest => signPaymentRequestWithMandate(paymentRequest, mandateId),
      complete: (pending, payload) => completeCard({ pendingRequestId: pending.pendingRequestId, paymentPayloadB64: payload }, auth.cardToken),
    });

    await recordAudit({
      event: 'card_create',
      amount_usd: request.amountUsd,
      mandate_id: mandateId,
      pending_request_id: request.pendingRequestId,
      card_id: request.card?.id,
      card_type_id: request.cardTypeId,
      status: request.status,
    });

    return rawJson(request.status === 'completed' && request.card ? request.card : cardPendingOutput(request, 'create', commandGroup));
  } catch (err: any) {
    return commandError(err, 'Card creation failed');
  }
}

async function cmdCardDetails(options: Record<string, string>): Promise<CommandResult> {
  const cardId = options.id;

  if (!cardId) {
    return {
      success: false,
      error: 'Missing required parameter: --id',
    };
  }

  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await getCardDetails(cardId, auth.cardToken);

    await recordAudit({
      event: 'card_details',
      card_id: cardId,
    });

    return rawJson(result.details);
  } catch (err: any) {
    return commandError(err, 'Card details request failed');
  }
}

async function cmdCardBalance(options: Record<string, string>): Promise<CommandResult> {
  const cardId = options.id;

  if (!cardId) {
    return {
      success: false,
      error: 'Missing required parameter: --id',
    };
  }

  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await getCardBalance(cardId, auth.cardToken);

    await recordAudit({
      event: 'card_balance',
      card_id: cardId,
      remaining_amount_usd: result.balance?.remainingAmountUsd,
    });

    return rawJson(result.balance);
  } catch (err: any) {
    return commandError(err, 'Card balance request failed');
  }
}

async function cmdCardTransactions(options: Record<string, string>): Promise<CommandResult> {
  const cardId = options.id;

  if (!cardId) {
    return {
      success: false,
      error: 'Missing required parameter: --id',
    };
  }

  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await listCardTransactions(cardId, auth.cardToken, {
      ...(options.type ? { type: options.type } : {}),
      ...(options.page || options['page-num'] || options.pageNum
        ? { pageNum: options.page || options['page-num'] || options.pageNum }
        : {}),
      ...(options.limit || options['page-size'] || options.pageSize
        ? { pageSize: options.limit || options['page-size'] || options.pageSize }
        : {}),
      ...(options['start-time'] || options.startTime
        ? { startTime: options['start-time'] || options.startTime }
        : {}),
      ...(options['end-time'] || options.endTime
        ? { endTime: options['end-time'] || options.endTime }
        : {}),
    });

    await recordAudit({
      event: 'card_transactions',
      card_id: cardId,
      count: result.transactions?.length || 0,
      total: result.total,
    });

    return rawJson(result);
  } catch (err: any) {
    return commandError(err, 'Card transactions lookup failed');
  }
}

async function cmdCard3dsLatest(options: Record<string, string>): Promise<CommandResult> {
  const cardId = options.id;

  if (!cardId) {
    return {
      success: false,
      error: 'Missing required parameter: --id',
    };
  }

  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await getLatestCard3ds(cardId, auth.cardToken);

    await recordAudit({
      event: 'card_3ds_latest',
      card_id: cardId,
      found: result.threeDS ? true : false,
    });

    return rawJson(result.threeDS ?? null);
  } catch (err: any) {
    return commandError(err, 'Card 3DS latest lookup failed');
  }
}

async function cmdCard3dsLatest1h(options: Record<string, string>): Promise<CommandResult> {
  const cardId = options.id;

  if (!cardId) {
    return {
      success: false,
      error: 'Missing required parameter: --id',
    };
  }

  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await listLatestHourCard3ds(cardId, auth.cardToken);

    await recordAudit({
      event: 'card_3ds_latest_1h',
      card_id: cardId,
      count: result.threeDS?.length || 0,
      window_minutes: result.windowMinutes,
    });

    return rawJson(result.threeDS || []);
  } catch (err: any) {
    return commandError(err, 'Card 3DS latest_1h lookup failed');
  }
}

function readCardProfile(options: Record<string, string>): unknown {
  const fieldFlags: Record<string, string> = {
    'first-name': 'firstName', firstName: 'firstName',
    'last-name': 'lastName', lastName: 'lastName', email: 'email', phone: 'phone',
  };
  const addressFlags: Record<string, string> = {
    country: 'country', city: 'city', 'address-line1': 'line1',
    'postal-code': 'postalCode', region: 'region', 'address-line2': 'line2',
  };
  if (options.profile !== undefined) {
    if ([...Object.keys(fieldFlags), ...Object.keys(addressFlags)].some(key => options[key] !== undefined)) {
      throw new Error('Use --profile or individual profile flags, not both');
    }
    return readJsonOption(options.profile, '--profile');
  }
  const profile: Record<string, unknown> = {};
  const address: Record<string, string> = {};
  for (const [flag, field] of Object.entries(fieldFlags)) {
    if (options[flag] !== undefined) {
      if (options[flag] === 'true') throw new Error(`--${flag} requires a value`);
      profile[field] = options[flag];
    }
  }
  for (const [flag, field] of Object.entries(addressFlags)) {
    if (options[flag] !== undefined) {
      if (options[flag] === 'true') throw new Error(`--${flag} requires a value`);
      address[field] = options[flag];
    }
  }
  if (Object.keys(address).length) profile.address = address;
  return profile;
}

async function cmdCardHolderCreate(options: Record<string, string>): Promise<CommandResult> {
  try {
    const profile = cardProfile(readCardProfile(options), false);
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await createCardholder(profile, auth.cardToken);

    await recordAudit({
      event: 'card_holder_create',
      kyc_status: result.cardholder?.kycStatus,
    });

    return rawJson(result.cardholder);
  } catch (err: any) {
    const details = apiErrorDetails(err);
    if (apiErrorCode(err) === 'cardholder_exists' && details?.cardholder) {
      return rawJson(details.cardholder);
    }
    return commandError(err, 'Card holder creation failed');
  }
}

async function cmdCardHolderUpdate(options: Record<string, string>): Promise<CommandResult> {
  try {
    const profile = cardProfile(readCardProfile(options), true);
    const revisionRaw = options.revision;
    if (revisionRaw !== undefined && (!/^\d+$/.test(revisionRaw) || !Number.isSafeInteger(Number(revisionRaw)) || Number(revisionRaw) < 1)) {
      throw new Error('--revision must be a positive integer');
    }
    const auth = await ensureCardServiceAuth();
    if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
    const result = await updateCardholder(profile, auth.cardToken, revisionRaw === undefined ? undefined : Number(revisionRaw));
    await recordAudit({ event: 'card_holder_update', kyc_status: result.cardholder.kycStatus, revision: result.cardholder.revision });
    return rawJson(result.cardholder);
  } catch (err: any) {
    return commandError(err, 'Card holder update failed');
  }
}

async function cmdCardHolderMe(): Promise<CommandResult> {
  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await getCardholder(auth.cardToken);

    await recordAudit({
      event: 'card_holder_me',
      holder_status: result.cardholder?.status,
      kyc_status: result.cardholder?.kycStatus,
    });

    return rawJson(result.cardholder);
  } catch (err: any) {
    return commandError(err, 'Card holder lookup failed');
  }
}

async function cmdCardRecharge(options: Record<string, string>, commandGroup: PrepaidCardCommandGroup): Promise<CommandResult> {
  const cardId = options.id;
  const mandateId = options.mandate;
  try {
    if (!mandateId || mandateId === 'true') throw new Error('Missing required parameter: --mandate');
    const requestId = options['request-id'];
    if (requestId === 'true') throw new Error('--request-id requires a value');
    if (cardId === 'true') throw new Error('--id requires a value');
    if (requestId && options.amount !== undefined) throw new Error('--request-id continues the original amount; omit --amount');
    if (!requestId && !cardId) throw new Error('Missing required parameter: --id');
    const amountUsd = requestId ? undefined : cardAmount(options.amount || '');
    const waitSeconds = cardWaitSeconds(options);
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const { request, completion } = await runCardFlow({ requestId, requestType: 'recharge', cardId, waitSeconds, commandGroup }, {
      initiate: () => initiateCardRecharge(cardId!, { amountUsd: amountUsd! }, auth.cardToken),
      getRequest: id => getCardRequest(id, auth.cardToken),
      sign: paymentRequest => signPaymentRequestWithMandate(paymentRequest, mandateId),
      complete: (pending, payload) => {
        const targetCard = pending.cardId || cardId;
        if (!targetCard) throw new Error('Recharge request has no cardId; provide the original --id');
        return completeCardRecharge(targetCard, { pendingRequestId: pending.pendingRequestId, paymentPayloadB64: payload }, auth.cardToken);
      },
    });

    await recordAudit({
      event: 'card_recharge',
      card_id: request.card?.id || request.cardId || cardId,
      amount_usd: request.amountUsd,
      mandate_id: mandateId,
      pending_request_id: request.pendingRequestId,
      status: request.status,
    });

    if (request.status === 'completed' && request.card) {
      const recharge = completion?.success && 'recharge' in completion
        ? completion.recharge : { amountUsd: request.amountUsd, feeUsd: request.feeUsd };
      return rawJson({ card: request.card, recharge });
    }
    return rawJson(cardPendingOutput(request, 'recharge', commandGroup));
  } catch (err: any) {
    return commandError(err, 'Card recharge failed');
  }
}

async function cmdCardWithdraw(options: Record<string, string>): Promise<CommandResult> {
  const cardId = options.id;

  if (!cardId) {
    return {
      success: false,
      error: 'Missing required parameter: --id',
    };
  }

  try {
    const amountUsd = options.amount === undefined ? undefined : cardAmount(options.amount);
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await requestCardWithdrawal(
      cardId,
      amountUsd ? { amountUsd } : {},
      auth.cardToken
    );

    await recordAudit({
      event: 'card_withdraw',
      card_id: cardId,
      amount_usd: amountUsd || null,
      withdrawal_id: result.withdrawalId,
    });

    return rawJson(result);
  } catch (err: any) {
    return commandError(err, 'Card withdrawal request failed');
  }
}

async function cmdCardWithdrawals(options: Record<string, string>): Promise<CommandResult> {
  const cardId = options.id;

  if (!cardId) {
    return {
      success: false,
      error: 'Missing required parameter: --id',
    };
  }

  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await listCardWithdrawals(cardId, auth.cardToken);

    await recordAudit({
      event: 'card_withdrawals',
      card_id: cardId,
      count: result.withdrawals?.length || 0,
    });

    return rawJson(result.withdrawals || []);
  } catch (err: any) {
    return commandError(err, 'Card withdrawals lookup failed');
  }
}

async function cmdCardWithdrawal(options: Record<string, string>): Promise<CommandResult> {
  const cardId = options.id;
  const withdrawalId = options['withdrawal-id'] || options.withdrawalId;

  if (!cardId || !withdrawalId) {
    return {
      success: false,
      error: 'Missing required parameters: --id, --withdrawal-id',
    };
  }

  try {
    const auth = await ensureCardServiceAuth();
    if (!auth) {
      return {
        success: false,
        error: 'Wallet is not connected. Run "connect" first.',
      };
    }

    const result = await getCardWithdrawal(cardId, withdrawalId, auth.cardToken);

    await recordAudit({
      event: 'card_withdrawal',
      card_id: cardId,
      withdrawal_id: withdrawalId,
      status: result.withdrawal?.status,
    });

    return rawJson(result.withdrawal);
  } catch (err: any) {
    return commandError(err, 'Card withdrawal lookup failed');
  }
}

async function cmdPayout(options: Record<string, string>): Promise<CommandResult> {
  const toAddress = options.to;
  const amount = options.amount;
  const payoutId = options.id;
  const network = options.network || DEFAULT_NETWORK;
  const assetAddress = options.asset || DEFAULT_ASSET;
  const mandateId = options.mandate;
  const bizId = options['biz-id'];
  const description = options.description;

  if (!toAddress || !amount || !payoutId) {
    return {
      success: false,
      error: 'Missing required parameters: --to, --amount, --id',
    };
  }

  // Validate address format
  if (!/^0x[a-fA-F0-9]{40}$/.test(toAddress)) {
    return {
      success: false,
      error: 'Invalid recipient address format',
    };
  }

  // Validate amount is numeric
  if (!/^\d+$/.test(amount)) {
    return {
      success: false,
      error: 'Amount must be a positive integer (smallest units)',
    };
  }

  if (!isUsdcPayment({ scheme: 'exact', asset: assetAddress, network })) {
    return { success: false, error: 'Payouts support USDC on Base only.' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return {
      success: false,
      error: 'Wallet is not connected. Run "connect" first.',
    };
  }

  const currency = getCurrencyFromAsset(assetAddress, network);

  try {
    const result = await createPayout(
      {
        agentId: auth.agent_id,
        toAddress,
        amount,
        currency,
        network,
        assetAddress,
        payoutId,
        ...(mandateId ? { mandateId } : {}),
        ...(bizId ? { bizId } : {}),
        ...(description ? { description } : {}),
      },
      auth.jwt
    );

    await recordAudit({
      event: 'payout_request',
      payout_id: payoutId,
      to: toAddress,
      amount,
      status: result.status,
      ...(mandateId ? { mandate_id: mandateId } : {}),
      ...(bizId ? { biz_id: bizId } : {}),
    });

    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Payout request failed',
    };
  }
}

async function cmdPayoutStatus(options: Record<string, string>): Promise<CommandResult> {
  const payoutId = options.id;

  if (!payoutId) {
    return {
      success: false,
      error: 'Missing required parameter: --id',
    };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return {
      success: false,
      error: 'Wallet is not connected. Run "connect" first.',
    };
  }

  try {
    const result = await getPayoutStatus(payoutId, auth.jwt);

    await recordAudit({
      event: 'payout_status_query',
      payout_id: payoutId,
      status: result.status,
    });

    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Payout status query failed',
    };
  }
}

async function cmdX402(options: Record<string, string>): Promise<CommandResult> {
  // Deprecated: x402 now delegates to x402-v3 logic (requires --mandate)
  return cmdX402V3(options);
}

// Default values for mandate creation
const DEFAULT_MANDATE_SECONDS = 8 * 3600; // 8 hours
const DEFAULT_MANDATE_CATEGORY = 'general';

async function cmdMandateCreate(options: Record<string, string>): Promise<CommandResult> {
  const description = options.desc;
  const limitAmount = options.amount;
  const validForSeconds = options.seconds;
  const category = options.category || DEFAULT_MANDATE_CATEGORY;
  const rawCurrency = options.currency || 'USDC';
  const currency = resolveCurrency(rawCurrency);

  if (!description || !limitAmount) {
    return {
      success: false,
      error: 'Missing required parameters: --desc, --amount',
    };
  }

  if (currency !== 'USDC' && currency !== CARD_USD_CURRENCY) {
    return {
      success: false,
      error: `Unsupported currency: "${rawCurrency}". Supported currencies: USDC, CARD_USD`,
    };
  }

  // Validate limitAmount is numeric
  if (!/^\d+$/.test(limitAmount)) {
    return {
      success: false,
      error: 'Amount must be a positive integer (atomic units)',
    };
  }

  // Use default seconds if not provided
  let seconds = DEFAULT_MANDATE_SECONDS;
  if (validForSeconds) {
    seconds = parseInt(validForSeconds, 10);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return {
        success: false,
        error: 'Seconds must be a positive integer',
      };
    }
  }

  const wait = parseWaitSeconds(options.wait);
  if (wait && typeof wait === 'object') return { success: false, error: wait.error };
  if (typeof wait === 'number' && currency === CARD_USD_CURRENCY) {
    return { success: false, error: '--wait is not supported for CARD_USD mandates. Check readiness with "mandate-status --id <id>".' };
  }

  // CARD_USD (linked card) mandates need the merchant / VIC scope. Validate it
  // locally so a bad flag fails with a field-level message before any call.
  let ext;
  const isCardMandate = currency === CARD_USD_CURRENCY;
  if (isCardMandate) {
    try {
      if (options.ext !== undefined) {
        if (hasAnyCardMandateFlag(options)) {
          return { success: false, error: 'Use either --ext or the --merchant-* / --transaction-ref flags, not both' };
        }
        ext = validateCardMandateExt(readJsonOption(options.ext, '--ext'));
      } else {
        ext = buildCardMandateExtFromFlags(options);
      }
      validateCardMandatePurpose(description);
    } catch (err: any) {
      if (err instanceof CardMandateExtError || err instanceof JsonOptionError) {
        return { success: false, error: `Invalid CARD_USD mandate: ${err.message}` };
      }
      throw err;
    }
  } else if (options.ext !== undefined || hasAnyCardMandateFlag(options)) {
    return { success: false, error: 'Merchant flags are only valid with --currency CARD_USD' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return {
      success: false,
      error: 'Wallet is not connected. Run "connect" first.',
    };
  }

  try {
    const result = await createIntentMandate(
      {
        intent: {
          naturalLanguage: description,
          category: category,
          currency: currency,
          limitAmount: limitAmount,
          validForSeconds: seconds,
          hostAllowlist: [],
          ...(ext ? { ext } : {}),
        },
      },
      auth.jwt
    );

    await recordAudit({
      event: 'mandate_create',
      mandate_id: result.mandateId,
      currency,
      limit: limitAmount,
      seconds: seconds,
    });

    if (result.status !== 'ok' && isCardMandate) {
      return {
        success: false,
        error: linkedCardErrorMessage(result.code, result.message || 'Mandate creation failed'),
        ...(result.code ? { code: result.code } : {}),
        data: result,
      };
    }

    if (typeof wait === 'number' && result.status === 'ok' && result.mandateId) {
      // Print the link before blocking, as one JSON line on stdout, so the
      // agent (or a wrapper) can hand it to the user while the wait runs.
      console.log(JSON.stringify({ event: 'authorization_required', mandateId: result.mandateId, authorizationUrl: result.authorizationUrl }));
      if (result.authorizationUrl) console.error(`Waiting up to ${wait}s for the user to sign: ${result.authorizationUrl}`);
      const waited = await waitForMandate(result.mandateId, auth.jwt, wait);
      return { ...waited, data: { mandateId: result.mandateId, authorizationUrl: result.authorizationUrl, ...(waited.data || {}) } };
    }

    return {
      success: result.status === 'ok',
      data: result,
      error: result.status !== 'ok' ? result.message : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Mandate creation failed',
    };
  }
}

class JsonOptionError extends Error {}

// `--flag '<json>'` or `--flag @path/to/file.json`
function readJsonOption(value: string, label: string): unknown {
  let text = String(value ?? '').trim();
  if (!text) throw new JsonOptionError(`${label} is empty`);
  if (text.startsWith('@')) {
    const file = text.slice(1);
    try {
      text = fs.readFileSync(path.resolve(file), 'utf8');
    } catch (err: any) {
      throw new JsonOptionError(`${label}: cannot read ${file} (${err?.code || err?.message || 'error'})`);
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new JsonOptionError(`${label} must be JSON or @file.json`);
  }
}

// Wallet-side codes for linked-card surfaces, translated for the agent. The
// wallet answers 404 both for a missing mandate and for a wallet that cannot
// use linked cards; we say so without guessing which.
function linkedCardErrorMessage(code: string | undefined, fallback: string): string {
  switch (code) {
    case 'card_payment_mode_not_enabled':
    case 'not_found':
    case 'NOT_FOUND':
      return 'Linked cards are not available for this wallet (or the resource was not found). Ask the user to check the Cards page in the FluxA wallet.';
    case 'mandate_not_found':
      return 'Mandate not found, or linked cards are not available for this wallet. Check the mandate id with "linked-card mandates".';
    case 'card_mandate_not_active':
      return `${fallback} Ask the user to approve the mandate in the wallet (see approvalUrl), then retry.`;
    case 'card_execution_mode_mismatch':
      return `${fallback} Only CARD_USD linked-card mandates can be paid with headless-checkout.`;
    case 'invalid_attempt_id':
      return 'attemptId is invalid. Pass the WPE payment attempt id (wpa_...) from the merchant checkout.';
    default:
      return fallback;
  }
}

function linkedCardError(err: any, fallback: string): CommandResult {
  const code = apiErrorCode(err);
  const details = err?.details && typeof err.details === 'object' ? err.details : undefined;
  return {
    success: false,
    error: linkedCardErrorMessage(code, err?.message || fallback),
    ...(code ? { code } : {}),
    ...(details?.mandateStatus ? { details: { mandateStatus: details.mandateStatus, approvalUrl: details.approvalUrl || null } } : {}),
  };
}

async function openPrivateOutput(outputPath: string) {
  const requestedPath = path.resolve(outputPath);
  const destination = path.join(await realpath(path.dirname(requestedPath)), path.basename(requestedPath));
  if (destination === path.join(await realpath(DATA_ROOT), 'audit.log')) {
    throw new Error('Reserved wallet path');
  }
  return { destination, file: await open(destination, 'wx', 0o600) };
}

function checkoutError(err: unknown): CommandResult {
  // Never echo a raw response, which may contain a one-time token or private URL.
  const code = err instanceof WalletApiError ? apiErrorCode(err) : undefined;
  const safeCode = code && /^[a-zA-Z0-9_-]{1,80}$/.test(code) && !code.startsWith('cpt_') ? code : 'checkout_request_failed';
  const messages: Record<string, string> = {
    buyer_profile_required: 'Provide the shipping address and checkout email before requesting a token.',
    cardholder_name_required: 'Add the cardholder name in Wallet before requesting a token.',
    idempotency_conflict: 'This key was used with different parameters. Check the original payment.',
    feature_not_enabled: 'Checkout is not available for this wallet.',
    payment_not_found: 'No payment found for this mandate and payment ID.',
    checkout_host_not_allowed: 'The checkout host is outside the mandate scope.',
    currency_mismatch: 'Use the mandate currency.',
    insufficient_mandate_balance: 'Insufficient remaining mandate balance.',
  };
  const setup = err instanceof WalletApiError ? err.details?.setupUrl : undefined;
  const tab = safeCode === 'buyer_profile_required' ? 'addresses' : safeCode === 'cardholder_name_required' ? 'cards' : null;
  const setupUrl = tab && typeof setup === 'string' && /^https:\/\/[a-zA-Z0-9.-]+\/\?tab=(addresses|cards)$/.test(setup)
    && setup.endsWith('=' + tab) ? setup : undefined;
  return {
    success: false,
    code: safeCode,
    error: Object.hasOwn(messages, safeCode) ? messages[safeCode] : 'Checkout request failed. Keep the original payment ID or retry with the same key and parameters.',
    ...(setupUrl ? { details: { setupUrl } } : {}),
  };
}

async function cmdAgenticPaymentToken(
  command: 'agentic-payment-token create' | 'agentic-payment-token status',
  options: Record<string, string>,
  positionals: string[],
): Promise<CommandResult> {
  const parsed = (command === 'agentic-payment-token create' ? checkoutTokenOptions : checkoutStatusOptions).safeParse(options);
  if (positionals.length || !parsed.success) {
    const field = !parsed.success && parsed.error.issues[0].path[0];
    return { success: false, error: (field ? `Invalid or missing --${field}.\n` : '') + COMMAND_USAGE[command] };
  }
  const args = parsed.data;
  const auth = await ensureValidJWT();
  if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };

  if ('payment-id' in args) {
    try {
      return rawJson(await getCheckoutPayment(auth.jwt, args.mandate, args['payment-id']));
    } catch (err) {
      return checkoutError(err);
    }
  }

  // Reserve the file before issuance so a local name collision cannot rotate a live token.
  const output = await openPrivateOutput(args['output-file']).catch(() => null);
  if (!output) return { success: false, error: 'Choose a new --output-file in a writable directory.' };
  const { file, destination } = output;
  let saved = false;
  try {
    const checkoutUrl = args['checkout-url'];
    const issued = await issueCheckoutToken(auth.jwt, args.mandate, {
      amount: args.amount, currency: args.currency, idempotencyKey: args['idempotency-key'], checkoutUrl,
    });
    if (!('checkoutToken' in issued)) return rawJson(issued);
    const { checkoutToken, ...receipt } = issued;
    try {
      await file.writeFile(JSON.stringify({ checkoutToken, checkoutUrl }) + '\n');
      await file.close();
      saved = true;
    } catch {
      return {
        success: false, code: 'output_file_write_failed', details: { paymentId: receipt.paymentId },
        error: 'Could not save the token. Retry with the same key and parameters and a new output file.',
      };
    }
    await recordAudit({ event: 'checkout_token_issued', payment_id: receipt.paymentId, mandate_id: args.mandate })
      .catch(() => console.error('Could not record the checkout audit event.'));
    return rawJson({ ...receipt, outputFile: destination });
  } catch (err) {
    return checkoutError(err);
  } finally {
    if (!saved) {
      await file.close().catch(() => {});
      await unlink(destination).catch(() => {});
    }
  }
}

async function cmdShippingAddress(
  command: 'shipping-address get' | 'shipping-address set',
  options: Record<string, string>,
  positionals: string[],
): Promise<CommandResult> {
  const write = command === 'shipping-address set';
  if (positionals.length || Object.keys(options).some(key => !write || key !== 'file') || (write && !options.file)) {
    return { success: false, error: COMMAND_USAGE[command] };
  }

  let profile: ShippingProfile | undefined;
  if (write) {
    if (options.file === '-' && process.stdin.isTTY) {
      return { success: false, error: 'Pipe a shipping profile to stdin or supply --file <path>.' };
    }
    let input: unknown;
    try {
      input = JSON.parse(fs.readFileSync(options.file === '-' ? 0 : options.file, 'utf8'));
    } catch {
      return { success: false, error: 'Could not read shipping JSON. Check --file and the JSON syntax.' };
    }
    const parsed = shippingProfile.safeParse(input);
    if (!parsed.success) {
      const field = parsed.error.issues[0].path.join('.') || 'profile';
      return { success: false, code: 'invalid_buyer_profile', error: `Invalid ${field}. See "shipping-address set --help".` };
    }
    profile = parsed.data;
  }
  const auth = await ensureValidJWT();
  if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };

  try {
    const data = profile
      ? await setAgentShippingAddress(auth.jwt, profile)
      : await getAgentShippingAddress(auth.jwt);
    await recordAudit({ event: write ? 'shipping_address_set' : 'shipping_address_get' });
    return rawJson(data);
  } catch (err) {
    // Upstream messages can echo personal details. Only surface the error code.
    const code = apiErrorCode(err);
    const error = code === 'NOT_FOUND' || code === 'not_found'
      ? 'Checkout shipping addresses are unavailable for this wallet.'
      : code === 'agent_not_authorized'
        ? 'Check wallet authorization with "fluxa-wallet status".'
        : 'Shipping address request failed. Check wallet access and the address format.';
    return { success: false, code, error };
  }
}

async function cmdLinkedCardList(options: Record<string, string>): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };

  let limit: number | undefined;
  if (options.limit !== undefined) {
    limit = parseInt(options.limit, 10);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return { success: false, error: '--limit must be an integer in [1, 100]' };
    }
  }

  try {
    const result = await listLinkedCards(auth.jwt, { limit, cursor: options.cursor });
    await recordAudit({ event: 'linked_card_list', count: result.cards.length });
    return rawJson(result);
  } catch (err: any) {
    return linkedCardError(err, 'Linked card list failed');
  }
}

async function cmdLinkedCardMandates(options: Record<string, string>): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };

  const cardId = options.card;
  const host = options.host;
  const amount = options.amount;
  if ((host && !amount) || (!host && amount)) {
    return { success: false, error: '--host and --amount must be given together' };
  }
  if (cardId && host) {
    return { success: false, error: 'Use either --card or --host/--amount, not both' };
  }
  if (amount !== undefined && !/^\d+$/.test(amount)) {
    return { success: false, error: '--amount must be a positive integer in cents (2000 = $20.00)' };
  }

  try {
    if (cardId) {
      const result = await listLinkedCardMandates(auth.jwt, cardId);
      await recordAudit({ event: 'linked_card_mandates', scope: 'card', count: result.mandates.length });
      return rawJson(result);
    }
    if (host) {
      const mandates = await getEligibleMandates(auth.jwt, {
        host: String(host).trim().toLowerCase(),
        amount: String(amount),
        currency: CARD_USD_CURRENCY,
      });
      await recordAudit({ event: 'linked_card_mandates', scope: 'eligible', count: mandates.length });
      return rawJson({ host, amount, currency: CARD_USD_CURRENCY, eligibleMandates: mandates });
    }
    const status = await getAgentSelfStatus(auth.jwt);
    const mandates = (status.mandates?.items || []).filter(
      (m: any) => String(m.currency || '').toUpperCase() === CARD_USD_CURRENCY
    );
    await recordAudit({ event: 'linked_card_mandates', scope: 'all', count: mandates.length });
    return rawJson({ currency: CARD_USD_CURRENCY, mandates });
  } catch (err: any) {
    return linkedCardError(err, 'Linked card mandate list failed');
  }
}

/** @deprecated Retained for existing scripts. Use mandate-status for mandate readiness. */
async function cmdLinkedCardSubcard(options: Record<string, string>): Promise<CommandResult> {
  const mandateId = options.mandate;
  if (!mandateId) return { success: false, error: 'Missing required parameter: --mandate' };

  const auth = await ensureValidJWT();
  if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };

  try {
    const mandate = await getCardMandate(auth.jwt, mandateId);
    if (String(mandate.currency || '').toUpperCase() !== CARD_USD_CURRENCY) {
      return { success: false, error: `Mandate ${mandateId} is a ${mandate.currency} mandate, not a linked-card (CARD_USD) mandate` };
    }
    await recordAudit({ event: 'linked_card_subcard', mandate_id: mandateId, status: mandate.status });
    return rawJson({
      mandateId: mandate.mandateId,
      status: mandate.status,
      isReady: mandate.status === 'signed' && mandate.cardvault?.canTransact === true,
      approvalUrl: mandate.approvalUrl,
      sourceCardId: mandate.sourceCardId,
      cardActivatedAt: mandate.cardActivatedAt,
      lastErrorCode: mandate.lastErrorCode,
      limitAmount: mandate.limitAmount,
      spentAmount: mandate.spentAmount ?? null,
      pendingSpentAmount: mandate.pendingSpentAmount ?? null,
      remainingAmount: mandate.remainingAmount ?? null,
      validFrom: mandate.validFrom,
      validUntil: mandate.validUntil,
      signedAt: mandate.signedAt,
      merchant: mandate.ext?.merchant ?? null,
      purpose: mandate.ext?.purpose ?? null,
      cardvault: mandate.cardvault ?? null,
    });
  } catch (err: any) {
    return linkedCardError(err, 'Linked card subcard query failed');
  }
}

async function cmdSingleUseCardCreate(options: Record<string, string>, positionals: string[]): Promise<CommandResult> {
  const allowed = ['mandate', 'amount', 'transaction-ref', 'output-file'];
  if (positionals.length || Object.keys(options).some(key => !allowed.includes(key))) {
    return { success: false, error: 'Unexpected arguments. See "linked-card single-use-card create --help".' };
  }
  const mandateId = options.mandate?.trim();
  const amount = options.amount?.replace(/^0+/, '');
  if (!mandateId) return { success: false, error: 'Missing required parameter: --mandate' };
  if (!amount || !/^[1-9][0-9]{0,19}$/.test(amount)) {
    return { success: false, error: '--amount must be a positive integer in cents.' };
  }
  const transactionReference = options['transaction-ref'] ?? `sub-${Date.now()}-${randomBytes(8).toString('hex')}`;
  if (!/^[A-Za-z0-9._:-]{1,50}$/.test(transactionReference)) {
    return { success: false, error: '--transaction-ref must use 1–50 letters, digits, dots, underscores, colons or hyphens.' };
  }
  const outputOption = options['output-file'];
  if (outputOption !== undefined && !outputOption.trim()) {
    return { success: false, error: '--output-file requires a path.' };
  }

  const auth = await ensureValidJWT();
  if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };

  let destination: string | undefined;
  let file: FileHandle | undefined;
  if (outputOption !== undefined) {
    try {
      ({ destination, file } = await openPrivateOutput(outputOption));
    } catch {
      return { success: false, error: 'Could not create --output-file. Choose a new file in a writable directory.' };
    }
  }

  try {
    const { card, credential } = await createSingleUseCard(auth.jwt, mandateId, amount, transactionReference);
    if (file) {
      await file.writeFile(JSON.stringify(credential, null, 2) + '\n');
      await file.close();
    }
    await recordAudit({
      event: 'linked_card_single_use_create',
      mandate_id: card.mandateId,
      virtual_card_id: card.virtualCardId,
      transaction_reference: card.transactionReference,
      amount: card.amount,
    }).catch(() => console.error('Could not record the single-use card audit event.'));
    return rawJson({ ...card, ...(destination ? { outputFile: destination } : { credential }) });
  } catch (error) {
    if (file && destination) {
      await file.close().catch(() => {});
      await unlink(destination).catch(() => {});
    }
    const context = { mandateId, transactionReference, amount };
    return error instanceof SingleUseCardError
      ? { success: false, code: error.code, error: error.message, details: { ...error.details, ...context } }
      : { success: false, code: 'output_file_write_failed', error: 'Could not write the credential file. Retry with the same amount and reference.', details: context };
  }
}

async function cmdHeadlessCheckout(options: Record<string, string>): Promise<CommandResult> {
  const mandateId = options.mandate;
  const attemptId = options.attempt;
  if (!mandateId || !attemptId) {
    return { success: false, error: 'Missing required parameters: --mandate, --attempt' };
  }

  let billing: Record<string, unknown> | undefined;
  if (options.billing !== undefined) {
    try {
      const parsed = readJsonOption(options.billing, '--billing');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { success: false, error: '--billing must be a JSON object' };
      }
      billing = parsed as Record<string, unknown>;
    } catch (err: any) {
      if (err instanceof JsonOptionError) return { success: false, error: err.message };
      throw err;
    }
  }

  const auth = await ensureValidJWT();
  if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };

  try {
    const result = await submitHeadlessCheckout(auth.jwt, mandateId, { attemptId, billing });
    await recordAudit({
      event: 'headless_checkout',
      mandate_id: mandateId,
      attempt_id: attemptId,
      status: result.attempt?.status,
    });
    return {
      success: true,
      data: {
        mandateId: result.mandateId,
        attempt: result.attempt,
        ...(result.attempt?.actionUrl
          ? { nextStep: 'Open attempt.actionUrl with the user to complete 3-D Secure, then check the order on the merchant side.' }
          : { nextStep: 'Check the order status on the merchant side.' }),
      },
    };
  } catch (err: any) {
    return linkedCardError(err, 'Headless checkout failed');
  }
}

// --wait support for mandate-create / mandate-status. Statuses that end the wait:
// READY means the user signed; FAILED means the link can no longer be signed.
const MANDATE_READY_STATUSES = new Set(['signed', 'active', 'authorized', 'approved']);
const MANDATE_FAILED_STATUSES = new Set(['rejected', 'declined', 'revoked', 'expired', 'cancelled', 'canceled']);
const MAX_MANDATE_WAIT_SECONDS = 900;

function parseWaitSeconds(raw: string | undefined): number | null | { error: string } {
  if (raw === undefined) return null;
  const n = Number(raw);
  if (!/^\d+$/.test(String(raw)) || !Number.isInteger(n) || n < 1 || n > MAX_MANDATE_WAIT_SECONDS) {
    return { error: `--wait must be a whole number of seconds from 1 to ${MAX_MANDATE_WAIT_SECONDS}` };
  }
  return n;
}

function mandatePollIntervalMs(): number {
  const n = Number(process.env.FLUXA_MANDATE_POLL_MS);
  return Number.isFinite(n) && n > 0 ? n : 3000;
}

/**
 * Poll a mandate until it is signed, rejected / expired, or `waitSeconds` pass.
 * Success only when signed; otherwise the result carries the last state seen.
 */
async function waitForMandate(mandateId: string, jwt: string, waitSeconds: number): Promise<CommandResult> {
  const deadline = Date.now() + waitSeconds * 1000;
  const interval = mandatePollIntervalMs();
  let last: MandateStatusResponse | undefined;
  let lastError: string | undefined;
  for (;;) {
    try {
      last = await getMandateStatus(mandateId, jwt);
      lastError = undefined;
      if (last.status !== 'ok') {
        return { success: false, data: last, error: last.message || 'Mandate status query failed' };
      }
      const st = last.mandate?.status;
      if (st && MANDATE_READY_STATUSES.has(st)) {
        await recordAudit({ event: 'mandate_wait', mandate_id: mandateId, status: st });
        return { success: true, data: last };
      }
      if (st && MANDATE_FAILED_STATUSES.has(st)) {
        await recordAudit({ event: 'mandate_wait', mandate_id: mandateId, status: st });
        return { success: false, code: `mandate_${st}`, data: last, error: `Mandate ${mandateId} is ${st}. Create a new mandate and send the user a fresh link.` };
      }
    } catch (err: any) {
      lastError = err?.message || 'Mandate status query failed'; // transient: keep polling
    }
    if (Date.now() + interval > deadline) break;
    await new Promise((r) => setTimeout(r, interval));
  }
  await recordAudit({ event: 'mandate_wait', mandate_id: mandateId, status: last?.mandate?.status || 'unknown', timed_out: true });
  return {
    success: false,
    code: 'wait_timeout',
    data: last,
    error: `Mandate ${mandateId} was not signed within ${waitSeconds}s (status: ${last?.mandate?.status || 'unknown'}${lastError ? `; last error: ${lastError}` : ''}). Check again with mandate-status --id ${mandateId}, or create a new mandate if the link expired.`,
  };
}

async function cmdMandateStatus(options: Record<string, string>): Promise<CommandResult> {
  const mandateId = options.id;

  if (!mandateId) {
    return {
      success: false,
      error: 'Missing required parameter: --id',
    };
  }

  const wait = parseWaitSeconds(options.wait);
  if (wait && typeof wait === 'object') return { success: false, error: wait.error };

  const auth = await ensureValidJWT();
  if (!auth) {
    return {
      success: false,
      error: 'Wallet is not connected. Run "connect" first.',
    };
  }

  if (typeof wait === 'number') return waitForMandate(mandateId, auth.jwt, wait);

  try {
    const result = await getMandateStatus(mandateId, auth.jwt);

    await recordAudit({
      event: 'mandate_status_query',
      mandate_id: mandateId,
      status: result.mandate?.status,
    });

    return {
      success: result.status === 'ok',
      data: result,
      error: result.status !== 'ok' ? result.message : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Mandate status query failed',
    };
  }
}

async function cmdX402V3(options: Record<string, string>): Promise<CommandResult> {
  const mandateId = options.mandate;
  const payloadJson = options.payload;

  if (!mandateId || !payloadJson) {
    return {
      success: false,
      error: 'Missing required parameters: --mandate, --payload',
    };
  }

  let payload: any;
  let payloadIsB64 = false;
  try {
    payload = JSON.parse(payloadJson);
  } catch {
    // Not valid JSON — try base64 decode (e.g. raw PAYMENT-REQUIRED header value)
    try {
      const decoded = Buffer.from(payloadJson, 'base64').toString('utf-8');
      payload = JSON.parse(decoded);
      payloadIsB64 = true;
    } catch {
      return {
        success: false,
        error: 'Invalid --payload: not valid JSON or base64-encoded JSON',
      };
    }
  }

  // x402 v2 branch: if x402Version === 2, route to v2 endpoint
  if (payload.x402Version === 2) {
    return cmdX402V2(mandateId, payload, payloadIsB64 ? payloadJson : undefined);
  }

  // --- existing v3 logic below ---

  const auth = await ensureValidJWT();
  if (!auth) {
    return {
      success: false,
      error: 'Wallet is not connected. Run "connect" first.',
    };
  }

  // Validate accepts array
  const accepts = payload.accepts;
  if (!Array.isArray(accepts) || accepts.length === 0) {
    return {
      success: false,
      error: 'Invalid payload: missing accepts array',
    };
  }

  try {
    await getUsdcMandate(mandateId, auth.jwt);
  } catch (err: any) {
    return { success: false, error: err.message };
  }
  const mandateCurrency = 'USDC';

  // Find accepts entry matching mandate currency
  const accept = accepts.find((a: any) => {
    if (!isUsdcPayment(a)) return false;
    const currency = getCurrencyFromAsset(a.asset || DEFAULT_ASSET, a.network || DEFAULT_NETWORK);
    return currency === mandateCurrency;
  });

  if (!accept) {
    const availableCurrencies = accepts.map((a: any) =>
      getCurrencyFromAsset(a.asset || DEFAULT_ASSET, a.network || DEFAULT_NETWORK)
    );
    return {
      success: false,
      error: `No accepts entry matches mandate currency "${mandateCurrency}". Available currencies in accepts: [${availableCurrencies.join(', ')}]`,
    };
  }

  try {
    const result = await requestX402V3Payment(
      {
        mandateId: mandateId,
        scheme: accept.scheme || 'exact',
        network: accept.network || DEFAULT_NETWORK,
        amount: accept.maxAmountRequired || '0',
        currency: getCurrencyFromAsset(accept.asset || DEFAULT_ASSET, accept.network || DEFAULT_NETWORK),
        assetAddress: accept.asset || DEFAULT_ASSET,
        payTo: accept.payTo,
        host: extractHost(accept.resource || ''),
        resource: accept.resource || '',
        description: accept.description || '',
        tokenName: accept.extra?.name || 'USD Coin',
        tokenVersion: accept.extra?.version || '2',
        validityWindowSeconds: accept.maxTimeoutSeconds || 60,
      },
      auth.jwt
    );

    await recordAudit({
      event: 'x402_v3_payment',
      mandate_id: mandateId,
      resource: accept.resource,
      amount: accept.maxAmountRequired,
    });

    return {
      success: result.status === 'ok',
      data: result,
      error: result.status !== 'ok' ? result.message : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'x402 v3 payment request failed',
    };
  }
}

// Top up the AgentMarket Balance. Orchestrates the marketplace proxy legs
// (initiate/finalize in src/market/client) around the wallet's own proven
// mandate + x402-v3 primitives — the in-process replacement for the planner's
// shell-out to `fluxa-wallet`.
async function cmdMarketTopup(positionals: string[], options: Record<string, string>): Promise<CommandResult> {
  // No vendor argument. The Balance is one per account, spendable at any
  // provider, so there was never a choice for the caller to make here -- the
  // argument only existed because the endpoint demanded one.
  //
  if (options.amount !== undefined && options.bundle !== undefined) {
    return { success: false, error: '--bundle and --amount are mutually exclusive. Buy a bundle or name an amount.' };
  }
  // Checked here as well as on the server so a typo fails before any auth or
  // order. The server stays the authority on the limits.
  if (options.amount !== undefined && !/^\$?\d+(\.\d{1,2})?$/.test(options.amount.trim())) {
    return { success: false, error: '--amount takes dollars with up to 2 decimals, e.g. --amount 12.50.' };
  }
  if (options.mandate !== undefined && (!options.mandate.trim() || options.mandate === 'true')) {
    return { success: false, error: '--mandate requires a mandate ID.' };
  }
  if (options.mandate !== undefined && (options.budget !== undefined || options.seconds !== undefined)) {
    return { success: false, error: '--budget and --seconds create a new mandate; they cannot be used with --mandate.' };
  }
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }
  try {
    let mandateId = options.mandate;
    let existingMandate: Awaited<ReturnType<typeof getMandateStatus>>['mandate'];
    const mandateCurrency = 'USDC';
    if (mandateId) {
      const result = await getMandateStatus(mandateId, auth.jwt);
      existingMandate = result.mandate;
      if (!existingMandate) {
        return { success: false, error: result.message || `Cannot read mandate ${mandateId}.` };
      }
      if (existingMandate.status !== 'signed' || existingMandate.isEnabled === false) {
        return { success: false, error: `Mandate ${mandateId} must be signed and enabled before reuse (status: ${existingMandate.status}).` };
      }
      const now = Date.now();
      const from = Date.parse(existingMandate.validFrom);
      const until = Date.parse(existingMandate.validUntil);
      if (!Number.isFinite(from) || !Number.isFinite(until) || from > now || until <= now) {
        return { success: false, error: `Mandate ${mandateId} is outside its validity window.` };
      }
      if (existingMandate.currency !== 'USDC') {
        return { success: false, error: `Mandate currency ${existingMandate.currency} is not supported for model topups. Use a USDC mandate.` };
      }
    }

    // 1. initiate — answers HTTP 402 with the x402 challenge on success
    const init = await topupInitiate(
      options.amount !== undefined
        ? { amount: options.amount.trim().replace(/^\$/, '') }
        : { bundle: options.bundle },
    );
    console.error(`· order ${init.orderId}: $${init.costCredits} -> $${init.balanceToGrant.toFixed(2)} Balance`);

    // 2. USDC only. Require a matching challenge before creating any mandate.
    const accepts = JSON.parse(init.rawBody)?.accepts;
    const usdcAccept = Array.isArray(accepts) && accepts.find(isUsdcPayment);
    if (!usdcAccept) {
      return { success: false, error: 'This deployment does not offer USDC topups on Base.' };
    }
    const amount = usdcAccept.maxAmountRequired;
    if (typeof amount !== 'string' || !/^\d+$/.test(amount) || BigInt(amount) <= 0n) {
      return { success: false, error: 'Topup challenge has no valid USDC payment amount.' };
    }
    // USDC budgets use 6-decimal atomic units.
    const budget = options.budget ? Number(options.budget) : Number(amount);
    console.error(`· paying on-chain: ${(budget / 1e6).toFixed(2)} USDC on Base`);
    if (existingMandate) {
      if (!/^\d+$/.test(existingMandate.remainingAmount) || BigInt(existingMandate.remainingAmount) < BigInt(amount)) {
        return { success: false, error: `Mandate ${mandateId} has insufficient remaining allowance for this topup.` };
      }
      console.error(`· reusing mandate ${mandateId} (${mandateCurrency})`);
    } else {
      const seconds = options.seconds ? Number(options.seconds) : 28800;
      const mc = await cmdMandateCreate({
        desc: `Top up $${init.balanceToGrant.toFixed(2)} AgentMarket Balance (paid in USDC)`,
        amount: String(budget),
        seconds: String(seconds),
        currency: mandateCurrency,
      });
      if (!mc.success) return mc;
      mandateId = mc.data.mandateId;
      const authUrl: string | undefined = mc.data.authorizationUrl;

      // 3. sign — the human approves the mandate URL; we poll until it's signed
      console.error(`\n  Sign the spending mandate (budget ${budget} ${mandateCurrency}, valid ${seconds}s)`);
      if (authUrl) console.error(`  ${authUrl}`);
      console.error('  open the link, approve, then this continues automatically...\n');
      const READY = new Set(['signed', 'active', 'authorized', 'approved']);
      let signed = false;
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
          const s = await getMandateStatus(mandateId, auth.jwt);
          const st = s.mandate?.status;
          if (st && READY.has(st)) { signed = true; break; }
        } catch { /* transient — keep polling */ }
      }
      if (!signed) {
        return { success: false, error: `mandate not signed in time — approve the link, then re-run with --mandate ${mandateId}.` };
      }
      console.error('  mandate signed');
    }

    // 4. sign the payment over the FULL 402 body via the wallet's proven x402-v3
    const paid = await cmdX402V3({ mandate: mandateId, payload: init.rawBody });
    if (!paid.success) return paid;
    const xPayment: string | undefined = paid.data?.xPaymentB64;
    if (!xPayment) return { success: false, error: 'x402-v3 did not return a payment token (xPaymentB64).' };

    // 5. finalize — POST the resource URL with the payment token (no bearer)
    const fin = await topupFinalize(init.resource, xPayment);
    // Balance fields first; older servers answer only in Units (100,000 = $1).
    const added = fin.added != null ? Number(fin.added) : fin.creditsAdded != null ? Number(fin.creditsAdded) / 100_000 : init.balanceToGrant;
    const after = fin.balanceRemaining != null ? Number(fin.balanceRemaining) : Number(fin.balance ?? 0) / 100_000;
    await recordAudit({ event: 'market_topup', order_id: init.orderId, mandate_id: mandateId, balance_added: added, rail: 'usdc' });
    return {
      success: true,
      raw: `+$${added.toFixed(2)} Balance · balance $${after.toFixed(2)}`,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'topup failed' };
  }
}

async function cmdX402V2(mandateId: string, payload: any, rawB64?: string): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return {
      success: false,
      error: 'Wallet is not connected. Run "connect" first.',
    };
  }

  // Validate: v2 requires resource as object with url
  if (!payload.resource || typeof payload.resource.url !== 'string') {
    return {
      success: false,
      error: 'Invalid v2 payload: missing resource.url',
    };
  }

  // Validate accepts array
  if (!Array.isArray(payload.accepts) || payload.accepts.length === 0) {
    return {
      success: false,
      error: 'Invalid v2 payload: missing accepts array',
    };
  }

  try {
    // If input was base64, pass as paymentRequestB64; otherwise pass decoded JSON
    const request: any = { mandateId };
    if (rawB64) {
      request.paymentRequestB64 = rawB64;
    } else {
      request.paymentRequest = payload;
    }

    const result = await requestX402V2Payment(request, auth.jwt);

    await recordAudit({
      event: 'x402_v2_payment',
      mandate_id: mandateId,
      resource: payload.resource?.url,
      x402Version: 2,
    });

    // Filter out paymentPayload, only keep paymentPayloadB64
    const { paymentPayload, ...filtered } = result;

    return {
      success: filtered.status === 'ok',
      data: filtered,
      error: filtered.status !== 'ok' ? filtered.message : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'x402 v2 payment request failed',
    };
  }
}

// ==================== Payment Link Commands ====================

async function cmdPaymentLinkCreate(options: Record<string, string>): Promise<CommandResult> {
  const amount = options.amount;
  if (!amount) {
    return { success: false, error: 'Missing required parameter: --amount' };
  }
  if (!/^\d+$/.test(amount)) {
    return { success: false, error: 'Amount must be a positive integer (smallest units)' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const result = await createPaymentLink(
      {
        amount,
        description: options.desc,
        resourceContent: options.resource,
        expiresAt: options.expires,
        maxUses: options['max-uses'] ? parseInt(options['max-uses'], 10) : undefined,
        network: options.network,
      },
      auth.jwt
    );

    await recordAudit({ event: 'paymentlink_create', amount, description: options.desc });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Payment link creation failed' };
  }
}

async function cmdPaymentLinkList(options: Record<string, string>): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const limit = options.limit ? parseInt(options.limit, 10) : undefined;
    const result = await listPaymentLinks(auth.jwt, limit);

    await recordAudit({ event: 'paymentlink_list', count: result.paymentLinks?.length });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'List payment links failed' };
  }
}

async function cmdPaymentLinkGet(options: Record<string, string>): Promise<CommandResult> {
  const linkId = options.id;
  if (!linkId) {
    return { success: false, error: 'Missing required parameter: --id' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const result = await getPaymentLink(linkId, auth.jwt);

    await recordAudit({ event: 'paymentlink_get', link_id: linkId });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Get payment link failed' };
  }
}

async function cmdPaymentLinkUpdate(options: Record<string, string>): Promise<CommandResult> {
  const linkId = options.id;
  if (!linkId) {
    return { success: false, error: 'Missing required parameter: --id' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  const updateParams: Record<string, any> = {};
  if (options.desc !== undefined) updateParams.description = options.desc;
  if (options.resource !== undefined) updateParams.resourceContent = options.resource;
  if (options.status !== undefined) updateParams.status = options.status;
  if (options.expires !== undefined) updateParams.expiresAt = options.expires === 'null' ? null : options.expires;
  if (options['max-uses'] !== undefined) updateParams.maxUses = options['max-uses'] === 'null' ? null : parseInt(options['max-uses'], 10);

  try {
    const result = await updatePaymentLink(linkId, updateParams, auth.jwt);

    await recordAudit({ event: 'paymentlink_update', link_id: linkId, updates: updateParams });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Update payment link failed' };
  }
}

async function cmdPaymentLinkDelete(options: Record<string, string>): Promise<CommandResult> {
  const linkId = options.id;
  if (!linkId) {
    return { success: false, error: 'Missing required parameter: --id' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const result = await deletePaymentLink(linkId, auth.jwt);

    await recordAudit({ event: 'paymentlink_delete', link_id: linkId });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Delete payment link failed' };
  }
}

async function cmdPaymentLinkPayments(options: Record<string, string>): Promise<CommandResult> {
  const linkId = options.id;
  if (!linkId) {
    return { success: false, error: 'Missing required parameter: --id' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const limit = options.limit ? parseInt(options.limit, 10) : undefined;
    const result = await getPaymentLinkPayments(linkId, auth.jwt, limit);

    await recordAudit({ event: 'paymentlink_payments', link_id: linkId });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Get payment link payments failed' };
  }
}

async function cmdCheckWallet(): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const wallet = await checkWalletLinked(auth.jwt, getEffectiveAgentId()?.agent_name);
    return { success: true, data: wallet };
  } catch (err: any) {
    return { success: false, error: err.message || 'Check wallet linking failed' };
  }
}

async function cmdLinkWallet(): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const wallet = await checkWalletLinked(auth.jwt, getEffectiveAgentId()?.agent_name);
    return { success: true, data: { ...wallet, message: wallet.linked
      ? "Agent is already linked to user's wallet." : 'Please ask user to open this URL to authorize wallet access.' } };
  } catch (err: any) {
    return { success: false, error: err.message || 'Link wallet failed' };
  }
}

async function cmdReceivedRecords(options: Record<string, string>): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const limit = options.limit ? parseInt(options.limit, 10) : undefined;
    const offset = options.offset ? parseInt(options.offset, 10) : undefined;
    const result = await listReceivedPayments(auth.jwt, limit, offset);

    await recordAudit({ event: 'received_records_list' });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'List received records failed' };
  }
}

async function cmdReceivedRecord(options: Record<string, string>): Promise<CommandResult> {
  const paymentId = options.id;
  if (!paymentId) {
    return { success: false, error: 'Missing required parameter: --id' };
  }

  const id = parseInt(paymentId, 10);
  if (isNaN(id)) {
    return { success: false, error: 'Invalid payment ID: must be a number' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const result = await getReceivedPayment(id, auth.jwt);

    await recordAudit({ event: 'received_record_get', payment_id: id });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Get received record failed' };
  }
}

async function cmdPaymentLinkRefundCreate(options: Record<string, string>): Promise<CommandResult> {
  const paymentIdStr = options['payment-id'];
  if (!paymentIdStr) {
    return { success: false, error: 'Missing required parameter: --payment-id' };
  }

  const paymentId = parseInt(paymentIdStr, 10);
  if (isNaN(paymentId)) {
    return { success: false, error: 'Invalid payment ID: must be a number' };
  }

  if (options.amount !== undefined && !/^\d+$/.test(options.amount)) {
    return { success: false, error: 'Amount must be a positive integer (atomic units)' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const result = await initiateRefund(
      {
        paymentId,
        amount: options.amount,
        reason: options.reason,
      },
      auth.jwt
    );

    await recordAudit({ event: 'paymentlink_refund_create', payment_id: paymentId, amount: options.amount, reason: options.reason });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Initiate refund failed' };
  }
}

async function cmdPaymentLinkRefundList(options: Record<string, string>): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const limit = options.limit ? parseInt(options.limit, 10) : undefined;
    const offset = options.offset ? parseInt(options.offset, 10) : undefined;
    const result = await listRefunds(auth.jwt, limit, offset);

    await recordAudit({ event: 'paymentlink_refund_list' });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'List refunds failed' };
  }
}

async function cmdPaymentLinkRefundGet(options: Record<string, string>): Promise<CommandResult> {
  const refundId = options.id;
  if (!refundId) {
    return { success: false, error: 'Missing required parameter: --id' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const result = await getRefund(refundId, auth.jwt);

    await recordAudit({ event: 'paymentlink_refund_get', refund_id: refundId });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Get refund failed' };
  }
}

async function cmdPaymentLinkRefundCancel(options: Record<string, string>): Promise<CommandResult> {
  const refundId = options.id;
  if (!refundId) {
    return { success: false, error: 'Missing required parameter: --id' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const result = await cancelRefund(refundId, auth.jwt);

    await recordAudit({ event: 'paymentlink_refund_cancel', refund_id: refundId });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Cancel refund failed' };
  }
}

async function cmdAgentVC(options: Record<string, string>): Promise<CommandResult> {
  const audience = options.audience;
  const challenge = options.challenge;
  if (!audience) {
    return { success: false, error: 'Missing required parameter: --audience' };
  }
  if (!challenge) {
    return { success: false, error: 'Missing required parameter: --challenge' };
  }
  if (Buffer.byteLength(challenge, 'utf8') > 4096) {
    return { success: false, error: 'challenge too large (max 4096 bytes)' };
  }

  const ttlRaw = options.ttl;
  const ttlSeconds = ttlRaw === undefined ? 3600 : parseInt(ttlRaw, 10);
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 86400) {
    return { success: false, error: 'ttl must be an integer in [1, 86400]' };
  }

  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const result = await issueVC(
      { audience, challenge, ttl_seconds: ttlSeconds },
      auth.jwt
    );

    await recordAudit({
      event: 'agent_vc_issue',
      audience,
      ttl_seconds: ttlSeconds,
      jti: result.jti,
    });

    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Issue VC failed' };
  }
}

async function cmdWalletAddress(): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const status = await getAgentSelfStatus(auth.jwt);

    await recordAudit({ event: 'wallet_address' });

    return { success: true, raw: status.agent.walletAddress };
  } catch (err: any) {
    return { success: false, error: err.message || 'Get wallet address failed' };
  }
}

async function cmdBalance(options: Record<string, string>): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const network = options.network;
    const status = await getAgentSelfStatus(auth.jwt, network);

    await recordAudit({ event: 'balance' });

    return { success: true, raw: JSON.stringify(status.balances, null, 2) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Get balance failed' };
  }
}

async function cmdMandates(): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  try {
    const status = await getAgentSelfStatus(auth.jwt);

    await recordAudit({ event: 'mandates_list' });

    return { success: true, raw: JSON.stringify(status.mandates, null, 2) };
  } catch (err: any) {
    return { success: false, error: err.message || 'List mandates failed' };
  }
}

const CARD_HISTORY_FLAGS = [
  'id', 'type', 'page', 'page-num', 'pageNum', 'limit', 'page-size', 'pageSize',
  'start-time', 'startTime', 'end-time', 'endTime',
];

async function cmdTransactions(
  command: string, options: Record<string, string>, positionals: string[]
): Promise<CommandResult> {
  if (positionals.length) return { success: false, error: `Unexpected argument. See "fluxa-wallet ${command} --help".` };
  if (command === 'linked-card transactions' && ('id' in options || 'card' in options)) {
    return { success: false, error: 'For one linked card, use "linked-card mandates --card <card_id>", then "mandate transactions --id <mandate_id>" for mandate activity.' };
  }

  const singleCard = command === 'prepaid-card transactions' && 'id' in options;
  const flags = singleCard ? CARD_HISTORY_FLAGS : ['status', 'from', 'to', 'limit', 'cursor'];
  const mandate = command === 'mandate transactions';
  for (const [key, value] of Object.entries(options)) {
    if (!flags.includes(key) && !(mandate && key === 'id')) {
      return { success: false, error: `Unsupported option --${key} for this query. See "fluxa-wallet ${command} --help".` };
    }
    if (!value.trim()) return { success: false, error: `--${key} requires a value` };
  }
  if (singleCard) return cmdCardTransactions(options);
  if (mandate && !options.id) return { success: false, error: 'Missing required parameter: --id' };

  const { limit, status, from, to, cursor } = options;
  if (limit !== undefined && (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100)) {
    return { success: false, error: '--limit must be an integer in [1, 100]' };
  }
  if (status !== undefined && !['all', 'completed', 'pending', 'failed'].includes(status)) {
    return { success: false, error: '--status must be all, completed, pending, or failed' };
  }

  let scope: TransactionScope = 'all';
  if (mandate) scope = { mandateId: options.id };
  if (command === 'prepaid-card transactions') scope = 'prepaid';
  if (command === 'linked-card transactions') scope = 'visa';
  const auth = await ensureValidJWT();
  if (!auth) return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  try {
    const page = await listWalletTransactions(auth.jwt, scope, { status, from, to, limit, cursor });
    await recordAudit({ event: 'transaction_history', command });
    return rawJson(page);
  } catch (err) {
    return commandError(err, 'Transaction history lookup failed');
  }
}

async function cmdRecentTransactions(options: Record<string, string>): Promise<CommandResult> {
  const auth = await ensureValidJWT();
  if (!auth) {
    return { success: false, error: 'Wallet is not connected. Run "connect" first.' };
  }

  const txLimit = options.limit ? parseInt(options.limit, 10) : undefined;
  if (txLimit !== undefined && (isNaN(txLimit) || txLimit < 1 || txLimit > 100)) {
    return { success: false, error: '--limit must be an integer in [1, 100]' };
  }

  try {
    const status = await getAgentSelfStatus(auth.jwt, undefined, txLimit);

    await recordAudit({ event: 'recent_transactions' });

    return { success: true, raw: JSON.stringify(status.recentTransactions.items, null, 2) };
  } catch (err: any) {
    return { success: false, error: err.message || 'List recent transactions failed' };
  }
}

// Main entry point
async function main() {
  const args = process.argv.slice(2);
  const { command, options, positionals, helpRequested } = parseArgs(args);
  const prepaidCardGroup = args[0] === 'card' ? 'card' : 'prepaid-card';

  // Version: `fluxa-wallet --version` / `-v` / `version`
  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(CLI_VERSION);
    process.exit(0);
  }

  // Per-command help: `fluxa-wallet <command> --help`
  if (helpRequested && command !== 'help' && command !== '--help' && command !== '-h') {
    const usage = COMMAND_USAGE[command];
    if (usage) {
      console.log(usage);
      process.exit(0);
    }
    // Unknown command with --help, fall through to global help
    printUsage();
    process.exit(0);
  }

  // Removed payment flags must never silently select a different payment rail.
  if (options.credit !== undefined || options.credits !== undefined) {
    output({ success: false, error: 'Credits payments are no longer supported. Use Card checkout or USDC; model topups use USDC on Base by default.' });
    process.exit(1);
  }

  // Initialize storage
  ensureDataDirs();
  await loadConfig();

  let result: CommandResult;

  switch (command) {
    // FluxA marketplace commands (ported from the planner CLI). All resolved
    // multi-word command strings route through one handler in src/market/client.
    case 'plan-tool-use':
    case 'market search':
    case 'market model remainingUsage':
    case 'market model usageHistory':
    case 'market keys':
    case 'market keys list':
    case 'market keys create':
    case 'market keys update':
    case 'market keys revoke':
    case 'market info':
    case 'market tokenplan':
    case 'market tokenplan list':
    case 'market tokenplan key':
    case 'market tokenplan usage':
    case 'market tokenplan buy':
    case 'market tokenplan order':
    case 'market tokenplan models':
    case 'market tokenplan redeem':
    case 'market tokenplan claim':
      result = await runMarketCommand(command, positionals, options);
      break;
    case 'market model topup':
      result = await cmdMarketTopup(positionals, options);
      break;
    case 'market':
    case 'market model':
      result = { success: false, error: `incomplete command: ${command}. See \`fluxa-wallet market info\`.` };
      break;
    case 'status':
      result = await cmdStatus();
      break;
    case 'connect': {
      const wait = options.wait === undefined ? undefined : options.wait === 'true' ? 10800 : Number(options.wait);
      if (wait !== undefined && (!Number.isInteger(wait) || wait < 0 || wait > 10800)) throw new ConnectionError('invalid_wait', '--wait must be 0..10800 seconds');
      const data = await beginConnection({ agent_id: options['agent-id'], client_name: options.client,
        runtime: options.runtime, hosting: options.hosting, validity: options.validity, reconnect: options.reconnect !== undefined });
      if (wait !== undefined && !data.connected) {
        console.log(JSON.stringify({ event: 'authorization_required', ...data }));
        result = { success: true, data: await connectionStatus(wait) };
      } else result = { success: true, data };
      break;
    }
    case 'connect-status':
      result = { success: true, data: await connectionStatus(options.wait === undefined ? 0 : options.wait === 'true' ? 10800 : Number(options.wait)) };
      break;
    case 'init':
      result = await cmdInit(options);
      break;
    case 'refreshJWT':
      result = await cmdRefresh();
      break;
    case 'prepaid-card list':
      result = await cmdCardList(options);
      break;
    case 'prepaid-card types':
      result = await cmdCardTypes();
      break;
    case 'prepaid-card create':
      result = await cmdCardCreate(options, prepaidCardGroup);
      break;
    case 'prepaid-card details':
      result = await cmdCardDetails(options);
      break;
    case 'prepaid-card balance':
      result = await cmdCardBalance(options);
      break;
    case 'transactions':
    case 'mandate transactions':
    case 'linked-card transactions':
    case 'prepaid-card transactions':
      result = await cmdTransactions(command, options, positionals);
      break;
    case 'prepaid-card 3ds latest':
      result = await cmdCard3dsLatest(options);
      break;
    case 'prepaid-card 3ds latest_1h':
      result = await cmdCard3dsLatest1h(options);
      break;
    case 'prepaid-card holder create':
      result = await cmdCardHolderCreate(options);
      break;
    case 'prepaid-card holder update':
      result = await cmdCardHolderUpdate(options);
      break;
    case 'prepaid-card holder me':
      result = await cmdCardHolderMe();
      break;
    case 'prepaid-card recharge':
      result = await cmdCardRecharge(options, prepaidCardGroup);
      break;
    case 'prepaid-card withdraw':
      result = await cmdCardWithdraw(options);
      break;
    case 'prepaid-card withdrawals':
      result = await cmdCardWithdrawals(options);
      break;
    case 'prepaid-card withdrawal':
      result = await cmdCardWithdrawal(options);
      break;
    case 'payout':
      result = await cmdPayout(options);
      break;
    case 'payout-status':
      result = await cmdPayoutStatus(options);
      break;
    case 'x402':
      result = await cmdX402(options);
      break;
    case 'mandate-create':
      result = await cmdMandateCreate(options);
      break;
    case 'mandate-status':
      result = await cmdMandateStatus(options);
      break;
    case 'agentic-payment-token':
      result = { success: false, error: COMMAND_USAGE[command] };
      break;
    case 'agentic-payment-token create':
    case 'agentic-payment-token status':
      result = await cmdAgenticPaymentToken(command, options, positionals);
      break;
    case 'shipping-address':
      result = { success: false, error: COMMAND_USAGE[command] };
      break;
    case 'shipping-address get':
    case 'shipping-address set':
      result = await cmdShippingAddress(command, options, positionals);
      break;
    case 'linked-card list':
      result = await cmdLinkedCardList(options);
      break;
    case 'linked-card mandates':
      result = await cmdLinkedCardMandates(options);
      break;
    case 'linked-card subcard':
      result = await cmdLinkedCardSubcard(options);
      break;
    case 'linked-card single-use-card create':
      result = await cmdSingleUseCardCreate(options, positionals);
      break;
    case 'linked-card single-use-card':
      result = { success: false, error: COMMAND_USAGE['linked-card single-use-card'] };
      break;
    case 'mandate':
      result = { success: false, error: COMMAND_USAGE.mandate };
      break;
    case 'linked-card':
      result = { success: false, error: 'Usage: fluxa-wallet linked-card <list | mandates | transactions | single-use-card create> [options]' };
      break;
    case 'headless-checkout':
      result = await cmdHeadlessCheckout(options);
      break;
    case 'x402-v3':
      result = await cmdX402V3(options);
      break;
    case 'paymentlink-create':
      result = await cmdPaymentLinkCreate(options);
      break;
    case 'paymentlink-list':
      result = await cmdPaymentLinkList(options);
      break;
    case 'paymentlink-get':
      result = await cmdPaymentLinkGet(options);
      break;
    case 'paymentlink-update':
      result = await cmdPaymentLinkUpdate(options);
      break;
    case 'paymentlink-delete':
      result = await cmdPaymentLinkDelete(options);
      break;
    case 'paymentlink-payments':
      result = await cmdPaymentLinkPayments(options);
      break;
    case 'received-records':
      result = await cmdReceivedRecords(options);
      break;
    case 'received-record':
      result = await cmdReceivedRecord(options);
      break;
    case 'paymentlink-refund-create':
      result = await cmdPaymentLinkRefundCreate(options);
      break;
    case 'paymentlink-refund-list':
      result = await cmdPaymentLinkRefundList(options);
      break;
    case 'paymentlink-refund-get':
      result = await cmdPaymentLinkRefundGet(options);
      break;
    case 'paymentlink-refund-cancel':
      result = await cmdPaymentLinkRefundCancel(options);
      break;
    case 'check-wallet':
      result = await cmdCheckWallet();
      break;
    case 'link-wallet':
      result = await cmdLinkWallet();
      break;
    case 'agent-vc':
      result = await cmdAgentVC(options);
      break;
    case 'wallet-address':
      result = await cmdWalletAddress();
      break;
    case 'balance':
      result = await cmdBalance(options);
      break;
    case 'mandates':
      result = await cmdMandates();
      break;
    case 'recent-transactions':
      result = await cmdRecentTransactions(options);
      break;
    case 'help':
    case '--help':
    case '-h':
      printUsage();
      process.exit(0);
    default:
      console.error(`Unknown command: ${command}`);
      printUsage();
      process.exit(1);
  }

  output(result);
  process.exit(result.success ? 0 : 1);
}

main().catch((err) => {
  if (err instanceof CredentialError) {
    output({ success: false, ...credentialFailure(err) });
    process.exit(1);
  }
  if (err instanceof ConnectionError) {
    output({ success: false, code: err.code, error: err.message,
      details: { retryable: err.retryable }, next_command: err.retryable ? 'fluxa-wallet connect-status --wait 100' : 'fluxa-wallet connect' });
    process.exit(1);
  }
  output({ success: false, code: 'wallet_operation_failed', error: err instanceof Error ? err.message : 'Wallet operation failed' });
  process.exit(1);
});
