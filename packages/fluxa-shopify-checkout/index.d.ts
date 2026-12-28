export class CheckoutApiError extends Error {
  constructor(status: number, message: string);
  status: number;
}

export type PreviewResult =
  | {
      status: "preview_ready";
      merchant: string;
      source: "shopify_webmcp";
      checkout_status: string;
      item: { variant_id: string; quantity: number; title: string | null };
      total: { currency: string; minor_units: number };
    }
  | {
      status: "checkout_reached";
      merchant: string;
      source: "page";
      items: { title: string; quantity: number }[];
      webmcp_status: string;
      total?: { currency: string; display_amount: string };
    }
  | {
      status: "navigation_failed" | "manual_verification" | "checkout_unavailable";
      merchant: string;
    }
  | { status: "cart_mismatch"; merchant: string; source?: "shopify_webmcp" }
  | { status: "browser_unavailable" | "worker_unavailable" | "preview_failed" };

export type AttemptResult =
  | { status: "submitted"; order_id: string }
  | {
      status: "processing" | "test_data_required" | "approval_expired" | "manual_verification"
        | "unsupported_checkout" | "identity_incomplete" | "total_mismatch" | "payment_fields_incomplete"
        | "checkout_unavailable" | "checkout_not_ready" | "cart_mismatch" | "payment_method_unavailable"
        | "payment_failed" | "reconciliation_required" | "browser_unavailable" | "credentials_unavailable";
      order_id?: never;
    };

export type CatalogSearchResult = {
  products: Array<{
    id: string;
    title: string;
    variants: Array<{
      id: string;
      url?: string;
      price?: { amount: number; currency: string };
      availability?: { available: boolean };
      seller?: { name: string; url?: string; domain?: string };
    }>;
  }>;
  messages?: Array<{ type: string; code: string; content: string }>;
  pagination?: { has_next_page: boolean; cursor?: string };
};

export type NativeCartSummary = {
  merchant: string;
  currency: string;
  items: { variant_id: string; title: string; quantity: number }[];
  totals: { type: string; amount: number; display_text?: string }[];
  messages: { type: string; content: string; code?: string; severity?: string; path?: string }[];
  links: { type: string; url: string; title?: string }[];
  expires_at?: string;
};

export type NativeCart = NativeCartSummary & {
  cart_ref: string;
};

export type NativeCheckoutQuote = NativeCartSummary & {
  checkout_ref: string;
  status: "incomplete" | "requires_escalation" | "ready_for_complete" | "complete_in_progress" | "completed" | "canceled";
  amount_provisional: boolean;
  continue_url?: string;
};

export type Offer = {
  protocol?: string;
  checkout_protocol?: "ucp" | "acp";
  actions?: Array<"quote" | "open_product">;
  brand?: string; image?: string; comparison_id?: string; product_url?: string;
  price_status?: "indexed" | "live"; observed_at?: string;
  product_id?: string;
  /** Stable numeric variant ID, when verified for the scoped Shopify catalog. */
  variant_id?: string;
  offer_id: string;
  merchant: string;
  merchant_name: string;
  title: string;
  variant_title?: string;
  options: Array<{ name: string; label: string }>;
  /** Amount in the currency's minor units. */
  price: { amount: number; currency: string };
  available: boolean;
};

export type OfferSearchResult = { offers: Offer[]; partial: boolean; next_indexed_offset?: number | null };

export type OfferDelivery = {
  country: string;
  postal_code?: string;
  region?: string;
  city?: string;
  address1?: string;
  address2?: string;
  first_name?: string;
  last_name?: string;
  phone?: string;
};

export type OfferQuote = Pick<NativeCartSummary, "merchant" | "currency" | "totals" | "messages" | "expires_at"> & {
  checkout_id: string;
  amount_provisional: boolean;
  status: "quoted" | "requires_action" | "needs_information" | "expired";
  required_fields?: Array<"email" | "delivery" | "fulfillment_option_id">;
  quote_request_id?: string;
  product_url?: string;
  payment_methods?: Array<"link" | "link_card" | "link_spt" | "fluxa_wallet">;
  shipping_choices?: Array<{id: string; title: string}>;
  checkout_url?: string;
};

/** Map of Shopify variant IDs to quantities. Catalog purchases use full variant GIDs. */
export type PurchaseItems = Record<string, number>;

export type PurchaseShippingOptions = Record<string, {
  selected_option_id: string;
}>;

export type PurchaseDeliveryOptions = Record<string, Array<{
  id: string;
  title?: string;
  amount?: string | number;
  display_text?: string;
}>>;

export type PurchaseQuote = {
  id: string;
  currency: string;
  minor_units: number;
  totals: { type: string; amount: string | number; display_text?: string }[];
  shipping_options: PurchaseShippingOptions;
  expires_at: number;
  delivery_options?: PurchaseDeliveryOptions;
  amount_provisional?: boolean;
  payment_methods?: Array<{ id: string; label: string }>;
};

export type PurchaseStatus = "draft" | "preparing" | "quoted" | "submitting" | "submitted"
  | "failed" | "requires_action" | "reconciliation_required" | "expired";

export type Purchase = {
  id: string;
  merchant: string;
  items: PurchaseItems;
  country: string;
  channel?: "shop_catalog" | "e2b_card";
  currency?: string;
  status: PurchaseStatus;
  quote?: PurchaseQuote;
  continue_url?: string;
  result?: {
    status: string;
    order_id?: string;
    reason?: string;
    delivery_options?: PurchaseDeliveryOptions;
  };
  order_status?: "placed" | "paid" | "fulfilled";
  tracking?: Array<{ company?: string; number?: string; url?: string }>;
};

export type PurchaseEvent = {
  id: number;
  purchase_id: string;
  type: string;
  data: Record<string, unknown>;
  created_at: number;
};

export type PurchaseMerchant = {
  merchant: string;
  status: "test_checkout" | "preview_only" | "catalog_only";
  products?: Array<{ variant_id: string; title: string; country: string; currency: string }>;
};

export type PurchaseProduct = {
  merchant: string;
  title: string;
  variants: Array<{
    variant_id: string;
    title: string;
    available: boolean;
    price: { amount: string; currencyCode: string };
    selected: boolean;
  }>;
};

export class ShopifyCheckoutClient {
  static fromEnv(options?: { timeoutMs?: number }): ShopifyCheckoutClient;
  constructor(options: { baseUrl: string; token?: string; timeoutMs?: number });
  readonly commerceOnly: boolean;
  searchMerchants(input?: {query?: string; after?: string; limit?: number}): Promise<{
    merchants: Array<{domain: string; name: string; protocol: string; listing_only?: boolean; store_url?: string}>; next: string | null;
  }>;
  searchOffers(input: { query: string; country: string; currency: string; limit?: number; merchant?: string;
    brand?: string; inStock?: boolean; indexedOffset?: number; maxAmount?: number; sort?: "relevance" | "price_asc" | "price_desc" }): Promise<OfferSearchResult>;
  /** Reuse requestId for an identical retry. Supply checkoutId and a new requestId to update an existing checkout. */
  quoteOffer(input: {
    offerId: string; quantity: number; requestId: string; checkoutId?: string; delivery?: OfferDelivery; fulfillmentOptionId?: string; email?: string;
  }): Promise<OfferQuote>;
  /** Trusted backend only. Send the private CLI file unchanged and match the saved payment ID. */
  startWalletCheckout(input: { handoff: Uint8Array; paymentId: string }): Promise<{ accepted: true; paymentId: string }>;
  /** Existing backend integrations. An accepted submission still requires a Wallet receipt. */
  startWalletCheckout(input: { checkoutUrl: string; checkoutToken: string }): Promise<{ accepted: true; paymentId: string }>;
  searchCatalog(input: { query: string; country: string; currency: string; limit?: number; cursor?: string }): Promise<CatalogSearchResult>;
  lookupCatalog(input: { url: string; country: string; currency: string }): Promise<CatalogSearchResult>;
  resolvePurchaseProduct(input: { url: string; country: string }): Promise<PurchaseProduct>;
  listPurchaseMerchants(): Promise<{ merchants: PurchaseMerchant[]; card_checkout?: boolean }>;
  createPurchase(input: {
    requestId: string; merchant: string; items: PurchaseItems; country: string;
  } & ({ channel?: never; currency?: never }
    | { channel: "shop_catalog"; currency: string }
    | { channel: "e2b_card"; currency?: string })): Promise<Purchase>;
  getPurchase(purchaseId: string): Promise<Purchase>;
  updatePurchaseCart(purchaseId: string, input: { items: PurchaseItems }): Promise<Purchase>;
  quotePurchase(purchaseId: string, input?: { shippingOptions?: PurchaseShippingOptions }): Promise<Purchase>;
  /** Confirm the current quote after the buyer explicitly approves it and any selected payment method. */
  confirmPurchase(purchaseId: string, input: { quoteId: string; paymentMethodId?: string }): Promise<Purchase>;
  listPurchaseEvents(purchaseId: string, input?: { after?: number }): Promise<{ events: PurchaseEvent[] }>;
  createCart(input: { merchant: string; items: { variantId: string; quantity: number }[]; country: string; currency: string; idempotencyKey: string }): Promise<NativeCart>;
  createCheckoutQuote(input: { merchant: string; cartRef: string; idempotencyKey: string }): Promise<NativeCheckoutQuote>;
  getCheckoutQuote(input: { merchant: string; checkoutRef: string }): Promise<NativeCheckoutQuote>;
  preview(input: { merchant: string; variantId: string; quantity?: number; country?: string }): Promise<PreviewResult>;
  getAttempt(approvalId: string): Promise<AttemptResult>;
  submitApprovedTest(approvalId: string): Promise<AttemptResult>;
}
