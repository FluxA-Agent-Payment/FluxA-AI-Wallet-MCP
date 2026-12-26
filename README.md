# FluxA AI Wallet MCP

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-fluxa-agent-payment-fluxa-ai-wallet-mcp-3e989b9b/badge.svg)](https://www.tensorblock.co/mcp/servers/github-fluxa-agent-payment-fluxa-ai-wallet-mcp-3e989b9b)

MCP server for FluxA AI Wallet with x402 (EIP-3009 exact) payment support.

## Packages

This repository contains two packages:

| Package | Description | Install |
|---------|-------------|---------|
| [`@fluxa-pay/fluxa-wallet-mcp`](https://www.npmjs.com/package/@fluxa-pay/fluxa-wallet-mcp) | MCP server for AI agent frameworks (Claude Desktop, etc.) | `npm install @fluxa-pay/fluxa-wallet-mcp` |
| [`@fluxa-pay/fluxa-wallet`](./packages/fluxa-wallet/) | Standalone CLI for scripts and automation | `npm install -g @fluxa-pay/fluxa-wallet` |

## Overview

This MCP server enables AI agents to make x402 payments using the FluxA Wallet API. It provides a simple interface for agents to register, authenticate, and execute blockchain payments without managing private keys locally.

## Features

- **Agent ID Management**: Register and manage FluxA Agent IDs
- **x402 Payment Support**: Generate EIP-3009 payment authorizations via FluxA Wallet API
- **Automatic JWT Refresh**: Automatically refreshes expired JWT tokens before payments
- **No Local Key Management**: All signing is handled by FluxA Wallet (no local private keys)
- **Policy Management**: Policies are managed remotely by FluxA Wallet
- **Environment Variable Support**: Configure via env vars or config file

## Quick Start

### CLI

```bash
npm install -g @fluxa-pay/fluxa-wallet
fluxa-wallet connect --client "My AI Client"
# Show authorization_url, then wait for browser approval:
fluxa-wallet connect-status --wait 100
```

### MCP Server

```bash
npm install
npm run build
npm start
```

### Development

```bash
npm run dev
```

### Build

```bash
# Build MCP server only
npm run build

# Build CLI bundle only
npm run build:wallet

# Build both
npm run build:all
```

### Configuration

The server stores configuration in `~/.fluxa-ai-wallet-mcp/config.json` by default.

You can override the data directory:

```bash
export FLUXA_DATA_DIR=/path/to/custom/dir
```

#### Agent ID Configuration

CLI/MCP 0.6.0 adds browser connection as the default setup. Use `connect_wallet`
and `get_wallet_connection` in MCP. No persistent identity is required before
connecting: the owner chooses an existing Agent ID or creates one in the wallet.
Check `fluxa-wallet status` first: `configured:true` with `wallet_linked:true`
means ready; continue the task without a connection link or polling. Token refresh and wallet access are independent.
`connect` checks a pending request first or calls AgentDID refresh. Successful refresh
returns `connected:true`, including when the wallet has yet to authorize this agent.
`status` reports `wallet_status` from the wallet status endpoint and supplies the
wallet-selected link when needed. Retry unknown status. When `connect` returns
an authorization URL, use `connect-status` to wait or rerun `connect` to claim.
If the client knows its ID, send `agent_id` (`connect --agent-id <id>`); the page
locks that identity and rejects a different owner account. Empty accounts create
an identity named after the requester only when the owner approves.

The request, approval link, and credential claim/retry windows each default to
3 hours (10800 seconds). Token validity is separately chosen by the owner.
The CLI omits validity by default: the server suggests 180 days for local
execution or macOS/Windows, and 7 days for cloud/VM/container or other environments.
Only send `--validity 1h|24h|7d|1mo|180d|1y` when the user explicitly specifies
a duration; the owner can still change it on the page. Use `--reconnect` to
request a new token when credentials are already valid.
The page displays requester name and execution environment,
without a comparison code. Credentials and login JWTs retain their existing
shape; consumers do not need session-aware authentication.

`token_expired`/`token_revoked` returns `reconnect_required: true`. Reconnect to
the same Agent ID, never re-run `init` as an automatic recovery step. Network
errors are retryable and do not require a new identity. Existing `init` and
`link-wallet` remain supported for explicit registration and legacy workflows.

The environment configuration methods below remain supported; injected
credentials take priority over saved files and must be updated/removed if stale.

There are **two methods** to configure Agent ID via environment variables:

**Method 1: Use existing credentials (highest priority)**

If you already have Agent ID credentials, set these environment variables:

```bash
export AGENT_ID=your-agent-id
export AGENT_TOKEN=your-token
export AGENT_JWT=your-jwt
```

This method bypasses registration and uses the provided credentials directly.
`AGENT_ID` and `AGENT_TOKEN` are sufficient: `AGENT_JWT` is an optional cache.
`status`/`connect` refresh an absent or expired JWT automatically with that token;
injected credentials remain authoritative and refreshed JWTs stay in memory.

**Method 2: Provide registration information**

If you don't have credentials yet, configure registration information:

```bash
export AGENT_NAME="Claude Desktop - John's MacBook"
export CLIENT_INFO="Claude Desktop v1.0 on macOS 14.1"
```

When these are set, calling `init_agent_id` with empty parameters `{}` will automatically register using this information.

**Priority order:**
1. Method 1 environment variables (AGENT_ID + AGENT_TOKEN; optional AGENT_JWT cache)
2. Config file (`~/.fluxa-ai-wallet-mcp/config.json`)
3. Method 2 environment variables (requires calling `init_agent_id`)
4. Manual registration (requires user input)

## MCP Tools

### 1. `init_agent_id`

Register a new FluxA Agent ID. This must be called before making payments.

**Configuration Methods:**

This tool supports two ways to provide registration information:

1. **Using environment variables (Method 2 above)**: If `AGENT_NAME` and `CLIENT_INFO` are set, simply call with empty parameters:
   ```json
   {}
   ```

2. **Using parameters**: If environment variables are not set, provide the information directly:
   ```json
   {
     "agent_name": "Claude Desktop - John's MacBook",
     "client_info": "Claude Desktop v1.0 on macOS 14.1"
   }
   ```

**Output:**
```json
{
  "status": "ok",
  "agent_id": "uuid-string",
  "message": "Agent ID registered successfully"
}
```

**Usage by Agent:**
- If environment variables are configured (Method 2), simply call `init_agent_id` with `{}`
- Otherwise:
  1. Choose a meaningful agent name (e.g., "Claude Desktop - User's Computer")
  2. Provide client information (e.g., "Claude Desktop v1.0 on macOS")
  3. Call this tool with the collected parameters

### 2. `request_x402_payment`

Generate an x402 payment authorization by calling FluxA Wallet API.

**Input:**
```json
{
  "payment_required": {
    "x402Version": 1,
    "accepts": [{
      "scheme": "exact",
      "network": "base",
      "maxAmountRequired": "10000",
      "resource": "https://example.com/api/data",
      "description": "API access",
      "mimeType": "application/json",
      "payTo": "0x...",
      "maxTimeoutSeconds": 300,
      "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      "extra": {
        "name": "USD Coin",
        "version": "2"
      }
    }]
  },
  "intent": {
    "why": "Access protected API endpoint",
    "http_method": "GET",
    "http_url": "https://example.com/api/data",
    "caller": "user-agent-name"
  },
  "options": {
    "validity_window_seconds": 60,
    "approval_id": "apprv_123"
  }
}
```

`approval_id` is optional. Supply it when the wallet instructs you to complete an external approval flow so the retry can be linked to that approval.

**Output:**
```json
{
  "status": "ok",
  "x_payment": "base64-encoded-payment-header",
  "x_payment_object": {
    "x402Version": 1,
    "scheme": "exact",
    "network": "base",
    "payload": { ... }
  }
}
```

**Error (Agent Not Registered):**
```json
{
  "status": "error",
  "code": "agent_not_registered",
  "message": "FluxA Agent ID not configured. Please register first.",
  "pmc": {
    "primer": "Please read and follow pmc.instructions...",
    "instructions": "Agent ID is not configured. Please call init_agent_id..."
  }
}
```

**Error (Approval Required):**
```json
{
  "status": "approval_required",
  "code": "approval_required",
  "message": "Approval required",
  "approvalId": "apprv_123",
  "approvalUrl": "https://wallet.fluxapay.xyz/approvals/apprv_123",
  "pmc": {
    "primer": "Please read and follow pmc.instructions...",
    "instructions": "Visit the approval URL, authorize the request, then call request_x402_payment again with options.approval_id=apprv_123."
  }
}
```

### 3. `request_payout`

Create a payout via FluxA Wallet API.

Notes:
- Amount must be provided in smallest units (e.g., USDC has 6 decimals, so `10000` = 0.01 USDC)
- Network, currency, and asset are hardcoded to Base mainnet USDC inside MCP (no need to pass them)
- `payout_id` is required and must be provided by the caller (idempotency key)

**Input:**
```json
{
  "to_address": "0x4eb5b229d43c30fc629d92bf7ed415d6d7f0cabe",
  "amount": "10000",
  "payout_id": "payout-test-017"
}
```

**Output (Pending Authorization):**
```json
{
  "payoutId": "payout-test-017",
  "status": "pending_authorization",
  "txHash": null,
  "approvalUrl": "http://localhost:3000/authorize-payout/payout-test-017",
  "expiresAt": 1763914398
}
```

If the payoutId already exists, status might be `succeeded` and include `txHash`.

### 4. `get_payout_status`

Query payout status from the Wallet App public endpoint. This is useful after authorizing a payout in the browser.

**Input:**
```json
{
  "payout_id": "payout-test-017"
}
```

**Output:**
```json
{
  "payoutId": "payout-test-017",
  "status": "succeeded",
  "txHash": "0x..."
}
```

### 5. `get_agent_status`

Query the current Agent ID configuration status.

**Input:** None

**Output:**
```json
{
  "configured": true,
  "agent_id": "uuid-string",
  "agent_name": "Claude Desktop - John's MacBook",
  "registered_at": "2024-01-01T00:00:00.000Z"
}
```

### 6. `create_intent_mandate`

Create an intent mandate for x402 v3 payments. This is the first step in the x402 v3 flow.

**Input:**
```json
{
  "intent": {
    "naturalLanguage": "I plan to spend up to 0.10 USDC to get Polymarket trading recommendations valid for 30 days.",
    "category": "trading_data",
    "currency": "USDC",
    "limitAmount": "100000",
    "validForSeconds": 2592000,
    "hostAllowlist": []
  }
}
```

**Output:**
```json
{
  "status": "ok",
  "mandateId": "mand_xxxxxxxxxxxxx",
  "authorizationUrl": "https://wallet.fluxapay.xyz/onboard/intent?oid=...",
  "expiresAt": "2024-01-01T00:10:00.000Z",
  "agentStatus": "ready"
}
```

**Usage by Agent:**
1. Call this tool with the intent parameters
2. Ask the user to open `authorizationUrl` to authorize and sign the mandate
3. Use the `mandateId` with `request_x402_v3_payment` for payments

### 7. `get_mandate_status`

Query the status of an intent mandate.

**Input:**
```json
{
  "mandate_id": "mand_xxxxxxxxxxxxx"
}
```

**Output:**
```json
{
  "status": "ok",
  "mandate": {
    "mandateId": "mand_xxxxxxxxxxxxx",
    "status": "signed",
    "naturalLanguage": "I plan to spend up to 0.10 USDC...",
    "currency": "USDC",
    "limitAmount": "100000",
    "spentAmount": "10000",
    "remainingAmount": "90000",
    "validFrom": "2024-01-01T00:00:00.000Z",
    "validUntil": "2024-01-31T00:00:00.000Z"
  }
}
```

### 8. `request_x402_v3_payment`

Sign an x402 v3 payment using an intent mandate. Requires a signed mandateId.

**Input:**
```json
{
  "mandate_id": "mand_xxxxxxxxxxxxx",
  "payment_required": {
    "x402Version": 1,
    "accepts": [{
      "scheme": "exact",
      "network": "base",
      "maxAmountRequired": "10000",
      "resource": "https://example.com/api/data",
      "description": "API access",
      "mimeType": "application/json",
      "payTo": "0x...",
      "maxTimeoutSeconds": 300,
      "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      "extra": {
        "name": "USD Coin",
        "version": "2"
      }
    }]
  },
  "intent": {
    "why": "Access protected API endpoint",
    "http_method": "GET",
    "http_url": "https://example.com/api/data",
    "caller": "user-agent-name"
  }
}
```

**Output:**
```json
{
  "status": "ok",
  "xPaymentB64": "eyJ4NDAyVmVyc2lvbi...",
  "xPayment": {
    "x402Version": 1,
    "scheme": "exact",
    "network": "base",
    "payload": { ... }
  },
  "paymentRecordId": 123,
  "expiresAt": 1700000060
}
```

**Error (Mandate Not Signed):**
```json
{
  "status": "denied",
  "code": "mandate_not_signed",
  "message": "Mandate does not allow this payment",
  "payment_model_context": {
    "primer": "Please read and follow...",
    "instructions": "The mandate is not signed yet. Ask user to sign at signUrl."
  }
}
```

## Workflow

### First-Time Setup

1. **Agent calls `request_x402_payment` without registration**
   - Server returns error with code `agent_not_registered`
   - PMC instructions guide the agent to register

2. **Agent collects user information**
   - Generate meaningful agent name based on environment
   - Prepare client info string

3. **Agent calls `init_agent_id`**
   - Server registers with FluxA Agent ID API
   - Returns agent_id, token, and JWT
   - Configuration is saved automatically

4. **Agent retries `request_x402_payment`**
   - Server calls FluxA Wallet API with JWT
   - Returns signed payment authorization
   - Agent adds X-Payment header and retries the HTTP request

### Subsequent Payments

Once registered, agents can directly call `request_x402_payment` without re-registering. The JWT is used to authenticate with FluxA Wallet API.

## API Endpoints

### FluxA Agent ID API

**Base URL:** `https://agentid.fluxapay.xyz`

**POST /register**
```bash
curl -X POST https://agentid.fluxapay.xyz/register \
  -H "Content-Type: application/json" \
  -d '{
    "agent_name": "My Agent",
    "client_info": "My Client v1.0"
  }'
```

**Response:**
```json
{
  "agent_id": "uuid-string",
  "token": "token-string",
  "jwt": "jwt-string"
}
```

### FluxA Wallet API

**Base URL:** `https://walletapi.fluxapay.xyz`

**POST /api/payment/x402V1Payment**
```bash
curl -X POST https://walletapi.fluxapay.xyz/api/payment/x402V1Payment \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $JWT_TOKEN" \
  -d '{
    "scheme": "exact",
    "network": "base",
    "amount": "10000",
    "currency": "USDC",
    "assetAddress": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "payTo": "0x...",
    "host": "example.com",
    "resource": "https://example.com/api/data",
    "description": "API access",
    "tokenName": "USD Coin",
    "tokenVersion": "2",
    "validityWindowSeconds": 60
  }'
```

#### x402 v3 Payment (Intent Mandate)

x402 v3 requires a user-signed intent mandate. The flow is:
1. Create an intent mandate (returns `mandateId` and `authorizationUrl`)
2. User opens `authorizationUrl` to authorize agent and sign the mandate
3. Use `mandateId` for subsequent payments

**POST /api/mandates/create-intent**

Create a new intent mandate. Can be called without JWT (returns instructions) or with JWT (creates mandate directly).

```bash
curl -X POST https://walletapi.fluxapay.xyz/api/mandates/create-intent \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $AGENT_JWT" \
  -d '{
    "intent": {
      "naturalLanguage": "I plan to spend up to 0.10 USDC to get Polymarket trading recommendations valid for 30 days.",
      "category": "trading_data",
      "currency": "USDC",
      "limitAmount": "100000",
      "validForSeconds": 2592000,
      "hostAllowlist": []
    }
  }'
```

**Response:**
```json
{
  "status": "ok",
  "mandateId": "mand_xxxxxxxxxxxxx",
  "authorizationUrl": "https://wallet.fluxapay.xyz/onboard/intent?oid=...",
  "expiresAt": "2024-01-01T00:10:00.000Z",
  "agentStatus": "ready"
}
```

**POST /api/payment/x402V3Payment**

Execute an x402 v3 payment using an intent mandate.

```bash
curl -X POST https://walletapi.fluxapay.xyz/api/payment/x402V3Payment \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $AGENT_JWT" \
  -d '{
    "mandateId": "mand_xxxxxxxxxxxxx",
    "scheme": "exact",
    "network": "base",
    "amount": "10000",
    "currency": "USDC",
    "assetAddress": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "payTo": "0xFf319473ba1a09272B37c34717f6993b3F385CD3",
    "host": "fluxa-x402-api.gmlgtm.workers.dev",
    "resource": "https://fluxa-x402-api.gmlgtm.workers.dev/polymarket_recommendations_last_1h",
    "description": "Get Polymarket trading recommendations",
    "tokenName": "USD Coin",
    "tokenVersion": "2",
    "validityWindowSeconds": 60
  }'
```

**Response:**
```json
{
  "status": "ok",
  "xPaymentB64": "eyJ4NDAyVmVyc2lvbi...",
  "xPayment": {
    "x402Version": 1,
    "scheme": "exact",
    "network": "base",
    "payload": {
      "signature": "0x...",
      "authorization": {
        "from": "0x...",
        "to": "0x...",
        "value": "10000",
        "validAfter": "1700000000",
        "validBefore": "1700000060",
        "nonce": "0x..."
      }
    }
  },
  "paymentRecordId": 123,
  "expiresAt": 1700000060
}
```

**GET /api/mandates/agent/{mandateId}**

Query mandate status.

```bash
curl -H "Authorization: Bearer $AGENT_JWT" \
  https://walletapi.fluxapay.xyz/api/mandates/agent/mand_xxxxxxxxxxxxx
```

**Response:**
```json
{
  "status": "ok",
  "mandate": {
    "mandateId": "mand_xxxxxxxxxxxxx",
    "status": "signed",
    "naturalLanguage": "I plan to spend up to 0.10 USDC...",
    "category": "trading_data",
    "currency": "USDC",
    "limitAmount": "100000",
    "spentAmount": "10000",
    "pendingSpentAmount": "0",
    "remainingAmount": "90000",
    "validFrom": "2024-01-01T00:00:00.000Z",
    "validUntil": "2024-01-31T00:00:00.000Z",
    "hostAllowlist": null,
    "mandateHash": "0x...",
    "signedAt": "2024-01-01T00:05:00.000Z",
    "createdAt": "2024-01-01T00:00:00.000Z",
    "updatedAt": "2024-01-01T00:05:00.000Z"
  }
}
```

## Architecture

```
MCP Server (stdio)
├── Agent ID Management
│   ├── Registration with FluxA Agent ID API
│   └── Local config storage (agent_id, token, jwt)
├── Wallet API Client
│   ├── x402V1Payment calls
│   ├── x402V3Payment calls (intent mandate)
│   ├── Intent Mandate management
│   └── JWT-based authentication
└── MCP Tools
    ├── init_agent_id
    ├── request_x402_payment (v1)
    ├── request_x402_v3_payment (v3 with mandate)
    ├── create_intent_mandate
    ├── get_mandate_status
    ├── request_payout
    ├── get_payout_status
    └── get_agent_status
```

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `FLUXA_DATA_DIR` | Data directory path | `~/.fluxa-ai-wallet-mcp` |
| **Method 1: Existing Credentials** | | |
| `AGENT_ID` | Agent ID (highest priority) | - |
| `AGENT_TOKEN` | Agent token (highest priority) | - |
| `AGENT_JWT` | Optional cached JWT for injected credentials | - |
| **Method 2: Registration Info** | | |
| `AGENT_NAME` | Agent name for registration | - |
| `CLIENT_INFO` | Client info for registration | - |
| **API Endpoints** | | |
| `AGENT_ID_API` | Agent ID API base URL | `https://agentid.fluxapay.xyz` |
| `WALLET_API` | Wallet API base URL | `https://walletapi.fluxapay.xyz` |

## Configuration File

Location: `~/.fluxa-ai-wallet-mcp/config.json`

```json
{
  "agentId": {
    "agent_id": "uuid-string",
    "token": "token-string",
    "jwt": "jwt-string",
    "agent_name": "My Agent",
    "client_info": "My Client v1.0",
    "registered_at": "2024-01-01T00:00:00.000Z"
  }
}
```

## JWT Token Management

The MCP server automatically manages JWT token lifecycle:

**Automatic Refresh:**
- Before each payment request, the server checks if the JWT is expired or expiring soon (within 5 minutes)
- If expired, automatically calls the refresh endpoint to get a new JWT
- Refresh uses the `agent_id` and `token` (which don't expire)

**Storage:**
- **Environment variables**: Refreshed JWT is stored in runtime memory (not persisted)
- **Config file**: Refreshed JWT is automatically saved to `~/.fluxa-ai-wallet-mcp/config.json`

**Manual Refresh:**
You can also manually refresh the JWT using curl:
```bash
curl -X POST https://agentid.fluxapay.xyz/refresh \
  -H "Content-Type: application/json" \
  -d '{"agent_id": "your-agent-id", "token": "your-token"}'
```

## Notes

- This is a stateless MCP server that delegates all payment logic to FluxA Wallet API
- No private keys are stored or managed locally
- Policy management (limits, approvals, etc.) is handled by FluxA Wallet
- All payment authorizations are signed by FluxA Wallet
- The JWT is used to authenticate all payment requests
- JWT tokens are automatically refreshed when expired (using agent_id + token)
- Agent ID registration is a one-time operation per agent instance

## Supported Networks

- Base (chainId: 8453)
- Base Sepolia (chainId: 84532)

## Supported Assets

- USDC on Base: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`

## License

MIT
