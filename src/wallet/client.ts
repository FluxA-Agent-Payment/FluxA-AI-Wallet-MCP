/**
 * FluxA Wallet API Client
 * Handles communication with FluxA Agent ID and Wallet APIs
 */

const AGENT_ID_API = process.env.AGENT_ID_API || 'https://agentid.fluxapay.xyz';
export const WALLET_API = process.env.WALLET_API || 'https://walletapi.fluxapay.xyz';
const WALLET_APP = process.env.WALLET_APP || 'https://wallet.fluxapay.xyz';
const CARD_SERVICE_API = process.env.CARD_SERVICE_API || 'https://agentcard.fluxapay.xyz';
const CARD_API_PREFIX = '/api/v2';
const AGENT_WALLET_APP = process.env.AGENT_WALLET_APP || 'https://agentwallet.fluxapay.xyz';
import { checkoutReceipt, issuedCheckout } from './checkout.js';
import { shippingResponse, type ShippingProfile } from './shippingAddress.js';
import { CredentialError } from '../agent/credentialError.js';

// JWT expiry buffer: refresh if expiring within 5 minutes
const JWT_EXPIRY_BUFFER_SECONDS = 300;

// Supported currencies
import type { CardMandateExt } from './cardMandateExt.js';

export const SUPPORTED_CURRENCIES = ['USDC', 'XRP', 'FLUXA_MONETIZE_CREDITS', 'CARD_USD'] as const;
export type SupportedCurrency = typeof SUPPORTED_CURRENCIES[number];

const CURRENCY_ALIASES: Record<string, SupportedCurrency> = {
  'usdc': 'USDC',
  'xrp': 'XRP',
  'fluxa_monetize_credits': 'FLUXA_MONETIZE_CREDITS',
  'fluxa-monetize-credits': 'FLUXA_MONETIZE_CREDITS',
  'fluxa-monetize-credit': 'FLUXA_MONETIZE_CREDITS',
  'fluxa_monetize_credit': 'FLUXA_MONETIZE_CREDITS',
  'credits': 'FLUXA_MONETIZE_CREDITS',
  'card_usd': 'CARD_USD',
  'card-usd': 'CARD_USD',
  'card': 'CARD_USD',
};

/**
 * Resolve a currency string to a supported currency, handling aliases.
 * Returns the canonical currency name or null if not recognized.
 */
export function resolveCurrency(input: string): SupportedCurrency | null {
  // Exact match (case-sensitive)
  if ((SUPPORTED_CURRENCIES as readonly string[]).includes(input)) {
    return input as SupportedCurrency;
  }
  // Alias match (case-insensitive)
  const alias = CURRENCY_ALIASES[input.toLowerCase()];
  return alias ?? null;
}

export interface RegisterAgentRequest {
  agent_name: string;
  client_info: string;
}

export interface RegisterAgentResponse {
  agent_id: string;
  token: string;
  jwt: string;
}

export interface X402PaymentRequest {
  scheme: string;
  network: string;
  amount: string;
  currency: string;
  assetAddress: string;
  payTo: string;
  host: string;
  resource: string;
  description: string;
  tokenName: string;
  tokenVersion: string;
  validityWindowSeconds: number;
  approvalId?: string;
}

export type X402PaymentResponse = string;

export class WalletApiError extends Error {
  status?: number;
  details?: any;

  constructor(message: string, status?: number, details?: any) {
    super(message);
    this.name = 'WalletApiError';
    this.status = status;
    this.details = details;
  }
}

export interface PayoutRequest {
  agentId: string;
  toAddress: string;
  amount: string; // smallest unit string
  currency: string; // e.g., 'USDC'
  network: string; // e.g., 'base'
  assetAddress: string; // token contract address
  payoutId: string; // idempotency key provided by caller
  mandateId?: string; // optional signed mandate for auto-approval
  bizId?: string; // optional external business ID for dedup
  description?: string; // optional human-readable description
}

export interface PayoutResponse {
  payoutId: string;
  status: string; // e.g., 'pending_authorization' | 'authorized' | 'succeeded' | 'confirmed' | 'failed' | ...
  txHash: string | null;
  approvalUrl?: string | null;
  expiresAt?: number;
  mandateId?: string | null;
  bizId?: string | null;
  // allow unknown fields as well
  [key: string]: any;
}

export interface CardRecord {
  id: string;
  cardTypeId: string | null;
  status: string;
  brand: string | null;
  lastFour: string | null;
  expiryMonth: string | null;
  expiryYear: string | null;
  remainingAmountUsd: string;
  fundedAmountUsd: string;
  currency: string;
  lastBalanceSyncedAt: string | null;
  limits: {
    perTransactionMaxUsd?: string;
    [key: string]: any;
  } | null;
  cardholder: {
    name: string;
    billingAddress?: {
      line1?: string | null;
      city?: string | null;
      state?: string | null;
      postalCode?: string | null;
      country?: string | null;
      [key: string]: any;
    } | null;
    [key: string]: any;
  } | null;
  policy: string | null;
  createdAt: string;
  [key: string]: any;
}

export interface CardholderRecord {
  id?: number | string;
  source?: 'legacy';
  revision?: number | null;
  kycStatus?: 'unverified' | 'pending' | 'approved' | 'failed' | 'processing' | 'not_recorded';
  profile?: CardholderProfile;
  nameLocked?: boolean;
  verificationUrl?: string | null;
  nextAction?: string | null;
  failureReason?: Record<string, unknown> | null;
  provider?: string;
  externalHolderId?: string | null;
  status?: string;
  statusDescription?: string | null;
  holderName?: string | null;
  holderModel?: string;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: any;
}

export interface WithdrawalRecord {
  withdrawalId: string;
  status: string;
  amountUsd: string;
  feeUsd: string;
  payoutTarget: string;
  payoutTxHash?: string | null;
  providerStatus?: string | null;
  failureStep?: string | null;
  failureReason?: string | null;
  retryCount?: number;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: any;
}

export interface CardChallengeResponse {
  challenge: string;
  expiresAt: string;
  audience: string;
}

export interface CardChargeInitiateResponse {
  pendingRequestId: string;
  paymentRequest?: any;
  cardTypeId?: string;
  requestType?: 'issue' | 'recharge';
  cardId?: string | null;
  card?: CardRecord | null;
  nextAction?: string;
  amountUsd?: string;
  feeUsd?: string;
  totalUsd?: string;
  expiresAt?: string;
  status: string;
}

export interface CardholderProfile {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: {
    country: string;
    city: string;
    line1: string;
    postalCode: string;
    region?: string;
    line2?: string;
  };
}

export type CardholderProfilePatch = Partial<Omit<CardholderProfile, 'address'>> & {
  address?: Partial<CardholderProfile['address']>;
};

export type CardTypeSelector =
  | { cardTypeId: string; binId?: never; bin?: never }
  | { binId: string; cardTypeId?: never; bin?: never }
  | { bin: string; cardTypeId?: never; binId?: never };

export interface CardTypeFee {
  status: 'free' | 'charged' | 'not_applicable' | 'unknown';
  amountUsd?: string;
  basisPoints?: number;
  conditions?: string;
}

export interface CardTypeRecord {
  cardTypeId: string;
  name: string;
  description: string;
  imageUrl: string | null;
  badge: string | null;
  sortOrder: number;
  network: string | null;
  region: string | null;
  bins: { binId: string; bin: string | null }[];
  features: Record<string, unknown>;
  fees: Record<string, CardTypeFee>;
  promotions: Record<string, unknown>;
  limits: { minInitialLoadUsd: string | null; maxInitialLoadUsd: string | null };
  availability: { canApply: boolean; reason: string | null };
  version: number;
}

export interface CardPendingSettlementResponse {
  success: false;
  status: 'payment_submitted';
  pendingRequestId: string;
  message?: string;
}

export type CompleteCardResponse =
  | { success: true; card: CardRecord }
  | CardPendingSettlementResponse;

export type CompleteRechargeResponse =
  | { success: true; card: CardRecord; recharge: { amountUsd: string; feeUsd: string } }
  | CardPendingSettlementResponse;

export interface CardListOptions {
  global?: boolean;
}

export interface CardTransactionListOptions {
  type?: string;
  pageNum?: string;
  pageSize?: string;
  startTime?: string;
  endTime?: string;
}

export interface CardTransactionRecord {
  transactionId: string;
  relatedTransactionId?: string | null;
  type: string;
  status: string;
  amount: string;
  currency: string;
  merchantAmount?: string | null;
  merchantCurrency?: string | null;
  fee?: string | null;
  crossBorderFee?: string | null;
  merchant?: {
    name?: string | null;
    category?: string | null;
    country?: string | null;
    city?: string | null;
    [key: string]: any;
  } | null;
  description?: string | null;
  time: string;
  [key: string]: any;
}

export interface CardTransactionsResponse {
  transactions: CardTransactionRecord[];
  pageNum: number;
  pageSize: number;
  total: number;
}

export interface Card3dsRecord {
  type: string;
  value: string;
  expiresAt: string | null;
  time: string;
  [key: string]: any;
}

export interface CardLatest3dsResponse {
  threeDS: Card3dsRecord | null;
}

export interface Card3dsListResponse {
  threeDS: Card3dsRecord[];
  windowMinutes: number;
}

export interface CardDetailsResponse {
  success: boolean;
  details: {
    cardId: string;
    pan: string;
    cvv: string;
    expiryMonth: string;
    expiryYear: string;
    holderName?: string;
    billingAddress?: any | null;
  };
}

/**
 * Register a new agent with FluxA Agent ID service
 */
export async function registerAgent(
  params: RegisterAgentRequest
): Promise<RegisterAgentResponse> {
  const url = `${AGENT_ID_API}/register`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Agent registration failed (${response.status}): ${errorText}`
    );
  }

  const data = await response.json();

  // Validate response has required fields
  if (!data.agent_id || !data.token || !data.jwt) {
    throw new Error(
      'Invalid registration response: missing agent_id, token, or jwt'
    );
  }

  return data as RegisterAgentResponse;
}

/**
 * Request x402 payment signature from FluxA Wallet API
 */
export async function requestX402Payment(
  params: X402PaymentRequest,
  jwt: string
): Promise<X402PaymentResponse> {
  const url = `${WALLET_API}/api/payment/x402V1Payment`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${jwt}`,
    },
    body: JSON.stringify(params),
  });

  const responseText = await response.text();

  if (!response.ok) {
    const message =
      responseText ||
      `Wallet API request failed (${response.status})`;
    throw new WalletApiError(message, response.status, responseText || null);
  }

  if (!responseText) {
    throw new WalletApiError('Wallet API returned empty response', response.status, responseText);
  }

  return responseText;
}

async function requestCardService<T>(
  path: string,
  cardServiceToken: string,
  options: {
    method?: string;
    body?: Record<string, unknown>;
    headers?: Record<string, string>;
  } = {}
): Promise<T> {
  const response = await fetch(`${CARD_SERVICE_API}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${cardServiceToken}`,
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const text = await response.text();
  let data: any = null;

  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = text;
  }

  if (!response.ok) {
    const message =
      typeof data === 'object' && data?.error
        ? data.error
        : text || `Card service request failed (${response.status})`;
    throw new WalletApiError(message, response.status, data);
  }

  return data as T;
}

export async function requestCardChallenge(): Promise<CardChallengeResponse> {
  const response = await fetch(`${CARD_SERVICE_API}${CARD_API_PREFIX}/auth/challenge`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
  });

  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = text;
  }

  if (!response.ok) {
    const message =
      typeof data === 'object' && data?.error
        ? data.error
        : text || `Card service challenge failed (${response.status})`;
    throw new WalletApiError(message, response.status, data);
  }

  if (!data?.challenge || !data?.audience) {
    throw new WalletApiError('Invalid card service challenge response', response.status, data);
  }

  return data as CardChallengeResponse;
}

export async function getCardServiceVc(jwt: string): Promise<string> {
  const challenge = await requestCardChallenge();
  const issued = await issueVC(
    {
      audience: challenge.audience,
      challenge: challenge.challenge,
      ttl_seconds: 600,
    },
    jwt
  );
  if (!issued.vc) {
    throw new WalletApiError('Agent ID did not return a card service VC', 500, issued);
  }
  return issued.vc;
}

/**
 * Create a payout via FluxA Wallet API
 */
export async function createPayout(
  params: PayoutRequest,
  jwt: string
): Promise<PayoutResponse> {
  const url = `${WALLET_API}/api/payouts`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${jwt}`,
      'x-agent-id': params.agentId,
    },
    body: JSON.stringify(params),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Wallet API request failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text) as PayoutResponse;
  } catch (e) {
    throw new WalletApiError('Invalid payout API response (not JSON)', response.status, text);
  }
}

export async function listCards(
  cardServiceToken: string,
  options: CardListOptions = {}
): Promise<{ cards: CardRecord[]; cardCount: number }> {
  const path = options.global ? `${CARD_API_PREFIX}/cards` : `${CARD_API_PREFIX}/cards?issuedBy=me`;
  return requestCardService(path, cardServiceToken);
}

export async function listCardTypes(cardServiceToken: string): Promise<{ cardTypes: CardTypeRecord[] }> {
  return requestCardService(`${CARD_API_PREFIX}/card-types`, cardServiceToken);
}

export async function getCardRequest(
  pendingRequestId: string,
  cardServiceToken: string
): Promise<CardChargeInitiateResponse> {
  return requestCardService(`${CARD_API_PREFIX}/cards/requests/${encodeURIComponent(pendingRequestId)}`, cardServiceToken);
}

export async function initiateCard(
  params: { amountUsd: string } & CardTypeSelector,
  cardServiceToken: string
): Promise<CardChargeInitiateResponse> {
  return requestCardService(`${CARD_API_PREFIX}/cards/initiate`, cardServiceToken, {
    method: 'POST',
    body: params,
  });
}

export async function completeCard(
  params: { pendingRequestId: string; paymentPayloadB64: string },
  cardServiceToken: string
): Promise<CompleteCardResponse> {
  return requestCardService(`${CARD_API_PREFIX}/cards/complete`, cardServiceToken, {
    method: 'POST',
    body: params,
  });
}

export async function getCardDetails(cardId: string, cardServiceToken: string): Promise<CardDetailsResponse> {
  return requestCardService(`${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/details`, cardServiceToken, {
    method: 'POST',
  });
}

export async function getCardBalance(
  cardId: string,
  cardServiceToken: string
): Promise<{
  card: CardRecord;
  balance: {
    fundedAmountUsd: string;
    remainingAmountUsd: string;
    currency: string;
    status: string;
    lastBalanceSyncedAt: string | null;
  };
}> {
  return requestCardService(`${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/balance`, cardServiceToken);
}

export async function listCardTransactions(
  cardId: string,
  cardServiceToken: string,
  options: CardTransactionListOptions = {}
): Promise<CardTransactionsResponse> {
  const query = new URLSearchParams();
  if (options.type) query.set('type', options.type);
  if (options.pageNum) query.set('pageNum', options.pageNum);
  if (options.pageSize) query.set('pageSize', options.pageSize);
  if (options.startTime) query.set('startTime', options.startTime);
  if (options.endTime) query.set('endTime', options.endTime);

  const suffix = query.toString() ? `?${query.toString()}` : '';
  return requestCardService(
    `${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/transactions${suffix}`,
    cardServiceToken
  );
}

export async function getLatestCard3ds(
  cardId: string,
  cardServiceToken: string
): Promise<CardLatest3dsResponse> {
  return requestCardService(`${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/3ds/latest`, cardServiceToken);
}

export async function listLatestHourCard3ds(
  cardId: string,
  cardServiceToken: string
): Promise<Card3dsListResponse> {
  return requestCardService(`${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/3ds`, cardServiceToken);
}

export async function createCardholder(
  params: CardholderProfile,
  cardServiceToken: string
): Promise<{ cardholder: CardholderRecord }> {
  return requestCardService(`${CARD_API_PREFIX}/cardholders/create`, cardServiceToken, {
    method: 'POST',
    body: { ...params },
  });
}

export async function getCardholder(
  cardServiceToken: string
): Promise<{ cardholder: CardholderRecord }> {
  return requestCardService(`${CARD_API_PREFIX}/cardholders/get`, cardServiceToken);
}

export async function updateCardholder(
  params: CardholderProfilePatch,
  cardServiceToken: string,
  revision?: number
): Promise<{ cardholder: CardholderRecord }> {
  return requestCardService(`${CARD_API_PREFIX}/cardholders/update`, cardServiceToken, {
    method: 'POST',
    body: { ...params },
    headers: revision === undefined ? undefined : { 'If-Match': `"${revision}"` },
  });
}

export async function initiateCardRecharge(
  cardId: string,
  params: { amountUsd: string },
  cardServiceToken: string
): Promise<CardChargeInitiateResponse> {
  return requestCardService(`${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/recharge/initiate`, cardServiceToken, {
    method: 'POST',
    body: params,
  });
}

export async function completeCardRecharge(
  cardId: string,
  params: { pendingRequestId: string; paymentPayloadB64: string },
  cardServiceToken: string
): Promise<CompleteRechargeResponse> {
  return requestCardService(`${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/recharge/complete`, cardServiceToken, {
    method: 'POST',
    body: params,
  });
}

export async function requestCardWithdrawal(
  cardId: string,
  params: { amountUsd?: string },
  cardServiceToken: string
): Promise<WithdrawalRecord> {
  return requestCardService(`${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/withdraw`, cardServiceToken, {
    method: 'POST',
    body: params,
  });
}

export async function listCardWithdrawals(
  cardId: string,
  cardServiceToken: string
): Promise<{ withdrawals: WithdrawalRecord[] }> {
  return requestCardService(`${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/withdrawals`, cardServiceToken);
}

export async function getCardWithdrawal(
  cardId: string,
  withdrawalId: string,
  cardServiceToken: string
): Promise<{ withdrawal: WithdrawalRecord }> {
  return requestCardService(
    `${CARD_API_PREFIX}/cards/${encodeURIComponent(cardId)}/withdrawals/${encodeURIComponent(withdrawalId)}`,
    cardServiceToken
  );
}

/**
 * Query payout status from Wallet App (requires Agent JWT)
 */
export async function getPayoutStatus(
  payoutId: string,
  jwt: string
): Promise<PayoutResponse> {
  const url = `${WALLET_API}/api/payouts/${encodeURIComponent(payoutId)}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${jwt}` },
  });
  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Wallet App status request failed (${response.status})`, response.status, text || null);
  }

  // Some dev servers may append stray characters (e.g., '%'). Try a lenient parse.
  try {
    return JSON.parse(text) as PayoutResponse;
  } catch {
    const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    if (end >= 0) {
      const sliced = text.slice(0, end + 1);
      try {
        return JSON.parse(sliced) as PayoutResponse;
      } catch {
        // fallthrough
      }
    }
    throw new WalletApiError('Invalid payout status response (not JSON)', response.status, text);
  }
}

/**
 * Extract host from URL
 */
export function extractHost(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host;
  } catch (e) {
    // If URL parsing fails, try to extract domain manually
    const match = url.match(/^(?:https?:\/\/)?([^\/]+)/);
    return match ? match[1] : url;
  }
}

/**
 * Map asset address + network to currency symbol.
 * Returns the canonical currency name.
 */
export function getCurrencyFromAsset(
  assetAddress: string,
  network: string
): string {
  const normalizedAddress = assetAddress.toLowerCase();
  const normalizedNetwork = network.toLowerCase();

  // Base USDC
  if (
    normalizedAddress === '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' &&
    (normalizedNetwork === 'base' || normalizedNetwork === 'eip155:8453')
  ) {
    return 'USDC';
  }

  // FLUXA_MONETIZE_CREDITS — identified by network prefix
  if (
    normalizedNetwork === 'fluxa-monetize-credits' ||
    normalizedNetwork.startsWith('fluxa-monetize')
  ) {
    return 'FLUXA_MONETIZE_CREDITS';
  }

  // Default to USDC for unrecognized assets on known EVM networks
  return 'USDC';
}

/**
 * Parse JWT and extract payload
 */
function parseJWT(jwt: string): any {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) {
      return null;
    }
    const payload = parts[1];
    const decoded = Buffer.from(payload, 'base64').toString('utf-8');
    return JSON.parse(decoded);
  } catch (e) {
    return null;
  }
}

/**
 * Check if JWT is expired or will expire soon
 * Returns true if JWT is expired or expiring within buffer time
 */
export function isJWTExpired(jwt: string): boolean {
  const payload = parseJWT(jwt);
  if (!payload || !payload.exp) {
    return true; // Invalid JWT, treat as expired
  }

  const now = Math.floor(Date.now() / 1000);
  const expiresAt = payload.exp;

  // Check if expired or expiring within buffer time
  return expiresAt <= (now + JWT_EXPIRY_BUFFER_SECONDS);
}

/**
 * Refresh JWT token using agent_id and token
 */
export async function refreshJWT(
  agent_id: string,
  token: string
): Promise<string> {
  const url = `${AGENT_ID_API}/refresh`;

  const response = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ agent_id, token }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as any;
    const code = body.error || body.code;
    if (['token_expired', 'token_revoked', 'invalid_token', 'agent_not_found'].includes(code)) {
      throw new CredentialError(code, agent_id);
    }
    throw new Error(`JWT refresh unavailable (${response.status}); retry without registering a new identity.`);
  }

  const data = await response.json();

  if (!data.jwt) {
    throw new Error('Invalid refresh response: missing jwt');
  }

  return data.jwt;
}

// ==================== Agent VC APIs ====================

export interface IssueVCRequest {
  challenge: string;
  audience: string;
  ttl_seconds: number;
}

export interface IssueVCResponse {
  vc: string;
  jti: string;
  issued_at: number;
  expires_at: number;
  kid: string;
}

/**
 * Issue an agent verifiable credential (VC) scoped to a third-party audience.
 * Authenticated with the login JWT; returns a short-lived VC (typ=agent-vc).
 */
export async function issueVC(
  params: IssueVCRequest,
  jwt: string
): Promise<IssueVCResponse> {
  const url = `${AGENT_ID_API}/agent/vc/issue`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${jwt}`,
    },
    body: JSON.stringify(params),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Issue VC failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text) as IssueVCResponse;
  } catch {
    throw new WalletApiError('Invalid issue VC response (not JSON)', response.status, text);
  }
}

// ==================== Intent Mandate APIs ====================

export interface IntentMandateIntent {
  naturalLanguage: string;
  category?: string;
  currency?: string;
  limitAmount: string;
  validForSeconds: number;
  hostAllowlist?: string[];
  // CARD_USD (linked card) mandates carry the merchant / VIC scope here.
  ext?: CardMandateExt;
}

export interface CreateIntentMandateRequest {
  intent: IntentMandateIntent;
}

export interface CreateIntentMandateResponse {
  status: string;
  mandateId: string;
  authorizationUrl: string;
  expiresAt?: string;
  agentStatus?: string;
  // Error fields
  code?: string;
  message?: string;
  payment_model_context?: {
    primer: string;
    instructions: string;
  };
}

/**
 * Create an intent mandate draft
 * Returns mandateId and authorizationUrl for user to sign
 */
export async function createIntentMandate(
  params: CreateIntentMandateRequest,
  jwt?: string
): Promise<CreateIntentMandateResponse> {
  const url = `${WALLET_API}/api/mandates/create-intent`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (jwt) {
    headers['Authorization'] = `Bearer ${jwt}`;
  }

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });

  const text = await response.text();

  try {
    return JSON.parse(text) as CreateIntentMandateResponse;
  } catch {
    throw new WalletApiError(
      `Invalid create-intent response (not JSON): ${text}`,
      response.status,
      text
    );
  }
}

export interface X402V3PaymentRequest {
  mandateId: string;
  scheme: string;
  network: string;
  amount: string;
  currency: string;
  assetAddress: string;
  payTo: string;
  host: string;
  resource: string;
  description: string;
  tokenName: string;
  tokenVersion: string;
  validityWindowSeconds?: number;
}

export interface X402V3PaymentResponse {
  status: string;
  xPaymentB64?: string;
  xPayment?: {
    x402Version: number;
    scheme: string;
    network: string;
    payload: {
      signature: string;
      authorization: {
        from: string;
        to: string;
        value: string;
        validAfter: string;
        validBefore: string;
        nonce: string;
      };
    };
  };
  paymentRecordId?: number;
  expiresAt?: number;
  message?: string;
  // Error fields
  code?: string;
  authorizationUrl?: string;
  intentOnboardUrl?: string;
  payment_model_context?: {
    primer: string;
    instructions: string;
  };
}

/**
 * Request x402 v3 payment with intent mandate
 */
export async function requestX402V3Payment(
  params: X402V3PaymentRequest,
  jwt: string
): Promise<X402V3PaymentResponse> {
  const url = `${WALLET_API}/api/payment/x402V3Payment`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${jwt}`,
    },
    body: JSON.stringify(params),
  });

  const text = await response.text();

  try {
    return JSON.parse(text) as X402V3PaymentResponse;
  } catch {
    throw new WalletApiError(
      `Invalid x402V3Payment response (not JSON): ${text}`,
      response.status,
      text
    );
  }
}

// ==================== x402 V2 Payment ====================

export interface X402V2PaymentRequest {
  mandateId: string;
  paymentRequest?: any;
  paymentRequestB64?: string;
  preferredAssets?: Array<{ network: string; asset: string }>;
}

/**
 * Request x402 v2 payment with intent mandate
 */
export async function requestX402V2Payment(
  params: X402V2PaymentRequest,
  jwt: string
): Promise<any> {
  const url = `${WALLET_API}/api/v2/payment/x402-payment`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${jwt}`,
    },
    body: JSON.stringify(params),
  });

  const text = await response.text();

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError(
      `Invalid x402V2 payment response (not JSON): ${text}`,
      response.status,
      text
    );
  }
}

// ==================== Payment Link APIs ====================

export interface CreatePaymentLinkRequest {
  amount: string;         // atomic units
  currency?: string;      // default "USDC"
  network?: string;       // "base" | "base-sepolia"
  description?: string;
  resourceContent?: string;
  expiresAt?: string;     // ISO 8601
  maxUses?: number;
}

export interface PaymentLinkResponse {
  id: number;
  linkId: string;
  amount: string;
  currency: string;
  network: string;
  payTo: string;
  assetAddress: string;
  scheme: string;
  description: string;
  resourceContent: string;
  status: string;
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpdatePaymentLinkRequest {
  description?: string;
  resourceContent?: string;
  status?: 'active' | 'disabled';
  expiresAt?: string | null;
  maxUses?: number | null;
}

export interface PaymentLinkPayment {
  id: number;
  payerAddress: string;
  amount: string;
  currency: string;
  settlementStatus: string;
  settlementTxHash: string | null;
  createdAt: string;
}

/**
 * Create a payment link
 */
export async function createPaymentLink(
  params: CreatePaymentLinkRequest,
  jwt: string
): Promise<{ success: boolean; paymentLink: PaymentLinkResponse }> {
  const url = `${WALLET_API}/api/payment-links`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${jwt}`,
    },
    body: JSON.stringify(params),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Create payment link failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid create payment link response (not JSON)', response.status, text);
  }
}

/**
 * List payment links
 */
export async function listPaymentLinks(
  jwt: string,
  limit?: number
): Promise<{ paymentLinks: PaymentLinkResponse[] }> {
  const params = new URLSearchParams();
  if (limit !== undefined) params.set('limit', String(limit));
  const qs = params.toString();
  const url = `${WALLET_API}/api/payment-links${qs ? `?${qs}` : ''}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `List payment links failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid list payment links response (not JSON)', response.status, text);
  }
}

/**
 * Get payment link details
 */
export async function getPaymentLink(
  linkId: string,
  jwt: string
): Promise<{ paymentLink: PaymentLinkResponse }> {
  const url = `${WALLET_API}/api/payment-links/${encodeURIComponent(linkId)}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Get payment link failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid get payment link response (not JSON)', response.status, text);
  }
}

/**
 * Update a payment link
 */
export async function updatePaymentLink(
  linkId: string,
  params: UpdatePaymentLinkRequest,
  jwt: string
): Promise<{ success: boolean; paymentLink: PaymentLinkResponse }> {
  const url = `${WALLET_API}/api/payment-links/${encodeURIComponent(linkId)}`;

  const response = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${jwt}`,
    },
    body: JSON.stringify(params),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Update payment link failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid update payment link response (not JSON)', response.status, text);
  }
}

/**
 * Delete a payment link
 */
export async function deletePaymentLink(
  linkId: string,
  jwt: string
): Promise<{ success: boolean; message: string }> {
  const url = `${WALLET_API}/api/payment-links/${encodeURIComponent(linkId)}`;

  const response = await fetch(url, {
    method: 'DELETE',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Delete payment link failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid delete payment link response (not JSON)', response.status, text);
  }
}

/**
 * Get payments for a payment link
 */
export async function getPaymentLinkPayments(
  linkId: string,
  jwt: string,
  limit?: number
): Promise<{ payments: PaymentLinkPayment[] }> {
  const params = new URLSearchParams();
  if (limit !== undefined) params.set('limit', String(limit));
  const qs = params.toString();
  const url = `${WALLET_API}/api/payment-links/${encodeURIComponent(linkId)}/payments${qs ? `?${qs}` : ''}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Get payment link payments failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid payment link payments response (not JSON)', response.status, text);
  }
}

export interface ReceivedPayment {
  id: number;
  payerAddress: string;
  amount: string;
  currency: string;
  settlementStatus: string;
  settlementTxHash: string | null;
  sourceType: string;
  description: string | null;
  paymentLinkId: string | null;
  payerEmail: string | null;
  createdAt: string;
}

export interface ReceivedPaymentDetail extends ReceivedPayment {
  network: string | null;
  payTo: string | null;
}

/**
 * List all received payments across all payment links
 */
export async function listReceivedPayments(
  jwt: string,
  limit?: number,
  offset?: number
): Promise<{ payments: ReceivedPayment[] }> {
  const params = new URLSearchParams();
  if (limit !== undefined) params.set('limit', String(limit));
  if (offset !== undefined) params.set('offset', String(offset));
  const qs = params.toString();
  const url = `${WALLET_API}/api/received-payments${qs ? `?${qs}` : ''}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `List received payments failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid received payments response (not JSON)', response.status, text);
  }
}

/**
 * Get a single received payment detail
 */
export async function getReceivedPayment(
  paymentId: number,
  jwt: string
): Promise<{ payment: ReceivedPaymentDetail }> {
  const url = `${WALLET_API}/api/received-payments/${encodeURIComponent(paymentId)}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Get received payment failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid received payment response (not JSON)', response.status, text);
  }
}

export async function checkWalletLinked(jwt: string, name = '') {
  const url = new URL(`${WALLET_API}/api/agent-connect/status`);
  if (name) url.searchParams.set('name', name);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${jwt}` }, signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new WalletApiError(
    response.status === 404 ? 'Wallet backend does not support the connection status endpoint.' : 'Wallet connection status unavailable.',
    response.status, null);
  const data = await response.json();
  if (data.status === 'authorized') return { linked: true, status: 'authorized' as const, linkUrl: undefined };
  if ((data.status !== 'unlinked' && data.status !== 'unauthorized') || typeof data.authorization_path !== 'string') {
    throw new Error('Invalid wallet connection status response.');
  }
  const link = new URL(data.authorization_path, AGENT_WALLET_APP);
  if (link.origin !== new URL(AGENT_WALLET_APP).origin || !data.authorization_path.startsWith('/')) {
    throw new Error('Invalid wallet authorization URL.');
  }
  return { linked: false, status: data.status as 'unlinked' | 'unauthorized', linkUrl: link.toString() };
}

export interface MandateStatusResponse {
  status: string;
  mandate?: {
    mandateId: string;
    status: string;
    isEnabled?: boolean;
    naturalLanguage: string;
    category?: string;
    currency: string;
    limitAmount: string;
    spentAmount: string;
    pendingSpentAmount: string;
    remainingAmount: string;
    validFrom: string;
    validUntil: string;
    hostAllowlist?: string[];
    maxAmountPerTx?: string;
    mandateHash: string;
    signedAt?: string;
    createdAt: string;
    updatedAt: string;
    signUrl?: string;
  };
  // Error fields
  code?: string;
  message?: string;
  payment_model_context?: {
    primer: string;
    instructions: string;
  };
}

/**
 * Get mandate status by mandateId
 */
export async function getMandateStatus(
  mandateId: string,
  jwt: string
): Promise<MandateStatusResponse> {
  const url = `${WALLET_API}/api/mandates/agent/${encodeURIComponent(mandateId)}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  try {
    return JSON.parse(text) as MandateStatusResponse;
  } catch {
    throw new WalletApiError(
      `Invalid mandate status response (not JSON): ${text}`,
      response.status,
      text
    );
  }
}

// ==================== Payment-Link Refund APIs ====================

export interface InitiateRefundRequest {
  paymentId: number;
  amount?: string;   // atomic units; omit for full refund
  reason?: string;
}

export interface RefundResponse {
  refundId: string;
  refundUrl: string;
  paymentId: number;
  linkId: string;
  sourceType: string;
  amount: string;
  currency: string;
  network: string;
  refundFrom: string;
  refundTo: string;
  status: string;          // pending | settled | failed | expired | cancelled
  refundTxHash: string | null;
  refundType: string;
  reason: string | null;
  originalAmount: string;
  originalTxHash: string | null;
  agentName: string;
  expiresAt: string;
  createdAt: string;
}

/**
 * Initiate a refund for a payment-link payment
 */
export async function initiateRefund(
  params: InitiateRefundRequest,
  jwt: string
): Promise<RefundResponse> {
  const url = `${WALLET_API}/api/payment-links/refunds/initiate`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${jwt}`,
    },
    body: JSON.stringify(params),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Initiate refund failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid initiate refund response (not JSON)', response.status, text);
  }
}

/**
 * List all payment-link refunds
 */
export async function listRefunds(
  jwt: string,
  limit?: number,
  offset?: number
): Promise<{ refunds: RefundResponse[] }> {
  const params = new URLSearchParams();
  if (limit !== undefined) params.set('limit', String(limit));
  if (offset !== undefined) params.set('offset', String(offset));
  const qs = params.toString();
  const url = `${WALLET_API}/api/payment-links/refunds${qs ? `?${qs}` : ''}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `List refunds failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid list refunds response (not JSON)', response.status, text);
  }
}

/**
 * Get a single payment-link refund by ID
 */
export async function getRefund(
  refundId: string,
  jwt: string
): Promise<RefundResponse> {
  const url = `${WALLET_API}/api/payment-links/refunds/${encodeURIComponent(refundId)}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Get refund failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid get refund response (not JSON)', response.status, text);
  }
}

/**
 * Cancel a pending payment-link refund
 */
export async function cancelRefund(
  refundId: string,
  jwt: string
): Promise<RefundResponse> {
  const url = `${WALLET_API}/api/payment-links/refunds/${encodeURIComponent(refundId)}/cancel`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Cancel refund failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid cancel refund response (not JSON)', response.status, text);
  }
}

/**
 * Agent self-status response (GET /api/agent/self/status).
 * All amounts are atomic-unit strings paired with a *Formatted decimal string
 * (USDC/XRP: 6 decimals, credits: 2 decimals).
 */
export interface AgentSelfStatusResponse {
  status: string;
  agent: {
    id: number;
    externalAgentId: string;
    name: string;
    isAuthorized: boolean;
    authorizationExpiry: string | null;
    walletAddress: string;
    monthly: Record<string, any>;
  };
  balances: {
    usdc?: Record<string, any>;
    credits?: Record<string, any>;
    xrp?: Record<string, any>;
  };
  mandates: {
    open: number;
    total: number;
    items: any[];
    itemsTruncated: boolean;
  };
  recentTransactions: {
    items: any[];
    limit: number;
    hasMore: boolean;
  };
}

/**
 * Get the agent's own status: the linked user's wallet address, balances
 * (USDC / XRP / credits), monthly headroom, open mandates, and recent
 * transactions. Requires the agent JWT.
 */
export async function getAgentSelfStatus(
  jwt: string,
  network?: string,
  txLimit?: number
): Promise<AgentSelfStatusResponse> {
  const params = new URLSearchParams();
  if (network) params.set('network', network);
  if (txLimit !== undefined) params.set('txLimit', String(txLimit));
  const qs = params.toString();
  const url = `${WALLET_API}/api/agent/self/status${qs ? `?${qs}` : ''}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${jwt}`,
    },
  });

  const text = await response.text();

  if (!response.ok) {
    throw new WalletApiError(text || `Get agent status failed (${response.status})`, response.status, text || null);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new WalletApiError('Invalid agent status response (not JSON)', response.status, text);
  }
}

// ==================== Linked card (VIC) agent-side APIs ====================

// Wallet endpoints answer with two envelopes: `{ success, data | error }` on
// /api/vic/* and `{ status: 'ok' | 'error', code, message, ... }` on
// /api/mandates/*. This helper parses either, and on failure throws a
// WalletApiError whose `details.code` carries the machine-readable code.
async function walletJsonRequest<T>(
  path: string,
  jwt: string,
  init: { method?: string; body?: unknown; redirect?: RequestRedirect; signal?: AbortSignal } = {}
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${jwt}` };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${WALLET_API}${path}`, {
    method: init.method || 'GET',
    redirect: init.redirect,
    signal: init.signal,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new WalletApiError(`Invalid wallet response (not JSON): ${text}`, response.status, text);
  }
  const failed = !response.ok || body?.success === false || body?.status === 'error';
  if (failed) {
    const code = body?.error?.code || body?.code || (response.status === 404 ? 'not_found' : undefined);
    const message = body?.error?.message || body?.message || `Wallet request failed (${response.status})`;
    const { error: _ignored, ...rest } = body && typeof body === 'object' ? body : {};
    throw new WalletApiError(message, response.status, { ...rest, code, message });
  }
  return { status: response.status, body: body as T };
}

export async function issueCheckoutToken(
  jwt: string,
  mandateId: string,
  params: { amount: string; currency?: string; idempotencyKey: string; checkoutUrl?: string },
) {
  const { status, body } = await walletJsonRequest<unknown>(
    `/api/mandates/agent/${encodeURIComponent(mandateId)}/checkout-tokens`, jwt,
    { method: 'POST', body: params, redirect: 'error', signal: AbortSignal.timeout(30_000) },
  );
  // A replay after redemption or expiry returns the existing payment without a token.
  const result = status === 201 ? issuedCheckout.parse(body) : checkoutReceipt.parse(body);
  if (result.mandateId !== mandateId) throw new Error('Unexpected checkout mandate');
  return result;
}

export async function getCheckoutPayment(jwt: string, mandateId: string, paymentId: string) {
  const { body } = await walletJsonRequest<unknown>(
    `/api/mandates/agent/${encodeURIComponent(mandateId)}/checkout-payments/${encodeURIComponent(paymentId)}`,
    jwt, { redirect: 'error', signal: AbortSignal.timeout(30_000) },
  );
  const receipt = checkoutReceipt.parse(body);
  if (receipt.mandateId !== mandateId || receipt.paymentId !== paymentId) throw new Error('Unexpected checkout receipt');
  return receipt;
}

export async function getAgentShippingAddress(jwt: string) {
  const { body } = await walletJsonRequest<unknown>('/api/vic/agent/buyer-profile', jwt);
  return shippingResponse.parse(body).data;
}

export async function setAgentShippingAddress(jwt: string, profile: ShippingProfile) {
  const { body } = await walletJsonRequest<unknown>('/api/vic/agent/buyer-profile', jwt, {
    method: 'PUT', body: profile,
  });
  const { data } = shippingResponse.parse(body);
  if (data.source !== 'agent') throw new Error('Wallet did not confirm the shipping override');
  return { saved: true, source: data.source };
}

export type TransactionScope = 'all' | 'visa' | 'prepaid' | { mandateId: string };

interface TransactionPage {
  status: 'ok';
  items: Record<string, unknown>[];
  pagination: { limit: number; hasMore: boolean; nextCursor: string | null };
  sources?: Record<string, { status: string; coverage?: string }>;
  mandate?: Record<string, unknown>;
}

export async function listWalletTransactions(
  jwt: string,
  scope: TransactionScope,
  filters: { status?: string; from?: string; to?: string; cursor?: string; limit?: string }
): Promise<TransactionPage> {
  const params = new URLSearchParams();
  let path = '/api/agent/self/transactions';
  if (typeof scope === 'string') {
    params.set('source', scope);
  } else {
    path = `/api/mandates/agent/${encodeURIComponent(scope.mandateId)}/transactions`;
  }
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined) params.set(key, value);
  }
  const query = params.toString();
  const { body } = await walletJsonRequest<TransactionPage>(query ? `${path}?${query}` : path, jwt);
  return body;
}

export interface LinkedCard {
  id: string;
  status: string;
  brand: string | null;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
}

export interface LinkedCardMandate {
  mandateId: string;
  status: string;
  currency: string;
  decimals: number;
  limitAmount: string;
  spentAmount: string;
  pendingSpentAmount: string;
  remainingAmount: string;
  isEnabled: boolean;
  naturalLanguage: string;
  purpose: string | null;
  sourceCardId: string | null;
  cardActivatedAt: string | null;
  lastErrorCode: string | null;
  validFrom: string;
  validUntil: string;
  signedAt: string | null;
  createdAt: string;
  approvalUrl: string | null;
}

export interface CardVaultMandateView {
  status: string;
  canTransact: boolean;
  validUntil: string | null;
}

export interface CardMandateDetail {
  mandateId: string;
  status: string;
  currency: string;
  decimals: number;
  limitAmount: string;
  spentAmount?: string;
  pendingSpentAmount?: string;
  remainingAmount?: string;
  naturalLanguage: string;
  category: string | null;
  cardExecutionMode: string;
  ext: {
    merchant: { name: string; url: string; country_code: string } | null;
    purpose: string | null;
  };
  sourceCardId: string | null;
  lastErrorCode: string | null;
  validFrom: string;
  validUntil: string;
  signedAt: string | null;
  cardActivatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  approvalUrl: string | null;
  cardvault?: CardVaultMandateView | null;
}

export async function listLinkedCards(
  jwt: string,
  options: { limit?: number; cursor?: string } = {}
): Promise<{ cards: LinkedCard[]; nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.cursor) params.set('cursor', options.cursor);
  const qs = params.toString();
  const { body } = await walletJsonRequest<{ success: true; data: { cards: LinkedCard[]; nextCursor: string | null } }>(
    `/api/vic/agent/cards${qs ? `?${qs}` : ''}`,
    jwt
  );
  return body.data;
}

export async function listLinkedCardMandates(
  jwt: string,
  cardId: string
): Promise<{ cardId: string; mandates: LinkedCardMandate[] }> {
  const { body } = await walletJsonRequest<{ success: true; data: { cardId: string; mandates: LinkedCardMandate[] } }>(
    `/api/vic/agent/cards/${encodeURIComponent(cardId)}/mandates`,
    jwt
  );
  return body.data;
}

export interface EligibleMandate {
  mandateId: string;
  status: string;
  currency: string;
  cardExecutionMode?: string | null;
  limitAmount: string;
  spentAmount: string;
  pendingSpentAmount: string;
  remainingAmount: string;
  validFrom: string;
  validUntil: string;
  [key: string]: unknown;
}

export async function getEligibleMandates(
  jwt: string,
  params: { host: string; amount: string; currency: string }
): Promise<EligibleMandate[]> {
  const qs = new URLSearchParams({ host: params.host, amount: params.amount, currency: params.currency });
  const { body } = await walletJsonRequest<{ status: 'ok'; eligibleMandates: EligibleMandate[] }>(
    `/api/mandates/eligible?${qs.toString()}`,
    jwt
  );
  return body.eligibleMandates || [];
}

export async function getCardMandate(jwt: string, mandateId: string): Promise<CardMandateDetail> {
  const { body } = await walletJsonRequest<{ status: 'ok'; mandate: CardMandateDetail }>(
    `/api/mandates/agent/${encodeURIComponent(mandateId)}`,
    jwt
  );
  return body.mandate;
}

export interface HeadlessCheckoutBilling {
  firstName?: string;
  lastName?: string;
  address1?: string;
  address2?: string;
  city?: string;
  state?: string;
  country?: string;
  zip?: string;
  phone?: string;
  email?: string;
  [key: string]: unknown;
}

export interface HeadlessCheckoutResult {
  mandateId: string;
  attempt: { attemptId: string; status: string; actionUrl: string | null };
  httpStatus: number;
}

export async function submitHeadlessCheckout(
  jwt: string,
  mandateId: string,
  params: { attemptId: string; billing?: HeadlessCheckoutBilling }
): Promise<HeadlessCheckoutResult> {
  const { status, body } = await walletJsonRequest<{
    status: 'ok';
    mandateId: string;
    attempt: HeadlessCheckoutResult['attempt'];
  }>(
    `/api/mandates/agent/${encodeURIComponent(mandateId)}/headless-checkout`,
    jwt,
    {
      method: 'POST',
      body: {
        attemptId: params.attemptId,
        ...(params.billing ? { paymentContext: { billing: params.billing } } : {}),
      },
    }
  );
  return { mandateId: body.mandateId, attempt: body.attempt, httpStatus: status };
}
