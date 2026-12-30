import { z } from "zod";
import { CheckoutApiError } from "./index.js";

function displayAmount(amount, currency) {
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code" });
  const digits = format.resolvedOptions().maximumFractionDigits;
  return format.format(amount / 10 ** digits).replace(/\s/g, " ");
}

const purchaseId = z.string().uuid();
const country = z.string().regex(/^[A-Z]{2}$/).describe("Two-letter country code.");
const currency = z.string().regex(/^[A-Z]{3}$/).describe("Three-letter currency code.");
const merchant = z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/);
const productUrl = z.string().url().max(2048).regex(/^https:\/\//);
const quantity = z.number().int().min(1).max(100);
const searchFields = {
  query: z.string().max(256).regex(/\S/),
  country,
  currency,
  limit: z.number().int().min(1).max(50).optional(),
};
const deliveryText = z.string().min(1).max(256).optional();
const offerDelivery = z.object({
  country,
  postal_code: deliveryText,
  region: deliveryText,
  city: deliveryText,
  address1: deliveryText,
  address2: deliveryText,
  first_name: deliveryText,
  last_name: deliveryText,
  phone: deliveryText,
}).strict();
const testItems = z.record(z.string().regex(/^[1-9][0-9]{0,19}$/), quantity)
  .describe("Map of numeric Shopify variant IDs to quantities.");
const catalogItems = z.record(z.string().max(512)
  .regex(/^gid:\/\/shopify\/ProductVariant\/[1-9][0-9]{0,19}(?:\?[^\s#]+)?$/), quantity)
  .describe("Map of exact Shopify variant GIDs from the catalog to quantities.");
const shippingOptions = z.record(z.string().min(1), z.object({
  selected_option_id: z.string().min(1),
}).strict()).describe("Map of delivery group IDs to selected options from the purchase.");
const createFields = {
  action: z.literal("create_purchase"),
  request_id: z.string().uuid().describe("Generate once for a new purchase and reuse on retry."),
  country,
};
const catalogCreateFields = {
  ...createFields,
  merchant: merchant.describe("Exact seller.domain of the selected catalog variants."),
  items: catalogItems,
};
const confirmFields = {
  purchase_id: purchaseId,
  quote_id: z.string().uuid(),
  buyer_approved: z.literal(true).describe("The buyer explicitly approved the exact quote shown."),
};

const shoppingRequests = [
  z.object({
    action: z.literal("search_merchants"),
    query: z.string().max(140).optional(),
    after: merchant.optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }).strict().describe("Find a registered store by name or domain. Pass next as after to continue."),
  z.object({
    action: z.literal("search_offers"),
    ...searchFields,
    merchant: merchant.optional().describe("Exact hostname returned by search_merchants. Omit indexed_offset for live lookup."),
    indexed_offset: z.number().int().nonnegative().safe().optional()
      .describe("Index only. Start at 0, then pass next_indexed_offset with unchanged filters."),
    brand: z.string().min(1).max(240).optional(),
    max_amount: z.number().int().nonnegative().safe().optional().describe("Maximum unit price in minor units."),
    in_stock: z.boolean().optional(),
    sort: z.enum(["relevance", "price_asc", "price_desc"]).optional(),
  }).strict().describe("Find merchant offers for a product and compare prices and availability."),
  z.object({
    action: z.literal("quote_offer"),
    offer_id: z.string().uuid().describe("Offer ID returned by search_offers."),
    quantity,
    request_id: z.string().uuid().describe("Reuse this ID for identical retries. Generate a new ID to update the quote."),
    checkout_id: z.string().uuid().optional().describe("Checkout ID returned by quote_offer. Include it to update that checkout."),
    fulfillment_option_id: z.string().min(1).max(240).optional().describe("ACP shipping choice ID from the previous quote."),
    email: z.string().email().max(254).optional().describe("Buyer-approved contact email when required for Shopify or ACP."),
    delivery: offerDelivery.optional().describe("Delivery details provided by the buyer."),
  }).strict().describe("Prepare or update a checkout quote for a selected offer."),
];

const requestSchema = z.union([
  ...shoppingRequests,
  z.object({
    action: z.literal("search_catalog"),
    ...searchFields,
    cursor: z.string().min(1).max(2048).optional(),
  }).strict().describe("Search products and variants."),
  z.object({
    action: z.literal("lookup_catalog"),
    url: productUrl,
    country,
    currency,
  }).strict().describe("Find Shopify catalog variants for a product URL."),
  z.object({
    action: z.literal("resolve"),
    url: productUrl.describe("Product URL from a configured Shopify test store."),
    country,
  }).strict().describe("Find purchasable variants and prices for a storefront product link."),
  z.object({
    action: z.literal("list_merchants"),
  }).strict().describe("List merchants and their checkout capabilities."),
  z.object({
    ...createFields,
    merchant: merchant.describe("Exact host from list_merchants."),
    items: testItems,
  }).strict().describe("Start a purchase for a configured test merchant."),
  z.object({
    ...catalogCreateFields,
    channel: z.literal("shop_catalog"),
    currency,
  }).strict().describe("Start a hosted checkout for variants selected from the Shopify catalog."),
  z.object({
    ...catalogCreateFields,
    channel: z.literal("e2b_card"),
    currency: currency.optional(),
  }).strict().describe("Start card checkout for variants selected from the Shopify catalog when list_merchants returns card_checkout as true."),
  z.object({
    action: z.literal("get_purchase"),
    purchase_id: purchaseId,
  }).strict().describe("Read the purchase and its current quote or receipt."),
  z.object({
    action: z.literal("update_cart"),
    purchase_id: purchaseId,
    items: z.union([testItems, catalogItems]),
  }).strict().describe("Replace all items in the purchase cart."),
  z.object({
    action: z.literal("quote_purchase"),
    purchase_id: purchaseId,
    shipping_options: shippingOptions.optional(),
  }).strict().describe("Prepare a quote. Use the available delivery options if selection is required."),
  z.object({
    action: z.literal("confirm_test_purchase"),
    ...confirmFields,
  }).strict().describe("Submit a test purchase against its approved quote."),
  z.object({
    action: z.literal("confirm_purchase"),
    ...confirmFields,
    payment_method_id: z.string().min(1).optional().describe("Payment method the buyer selected from the current quote, if offered. Omit for e2b_card."),
  }).strict().describe("Submit a catalog purchase against its approved final quote."),
  z.object({
    action: z.literal("list_events"),
    purchase_id: purchaseId,
    after: z.number().int().nonnegative().safe().optional()
      .describe("Last event ID read. Start at zero."),
  }).strict().describe("Read purchase events after the cursor."),
]);

function execute(client, request) {
  switch (request.action) {
    case "search_merchants":
      return client.searchMerchants(request);
    case "search_offers":
      return client.searchOffers({ ...request, indexedOffset: request.indexed_offset, inStock: request.in_stock, maxAmount: request.max_amount });
    case "quote_offer":
      return client.quoteOffer({
        offerId: request.offer_id, quantity: request.quantity, requestId: request.request_id,
        checkoutId: request.checkout_id, delivery: request.delivery,
        fulfillmentOptionId: request.fulfillment_option_id, email: request.email,
      });
    case "search_catalog":
      return client.searchCatalog(request);
    case "lookup_catalog":
      return client.lookupCatalog(request);
    case "resolve":
      return client.resolvePurchaseProduct(request);
    case "list_merchants":
      return client.listPurchaseMerchants();
    case "create_purchase":
      return client.createPurchase({ ...request, requestId: request.request_id });
    case "get_purchase":
      return client.getPurchase(request.purchase_id);
    case "update_cart":
      return client.updatePurchaseCart(request.purchase_id, request);
    case "quote_purchase":
      return client.quotePurchase(request.purchase_id, { shippingOptions: request.shipping_options });
    case "confirm_test_purchase":
    case "confirm_purchase":
      return client.confirmPurchase(request.purchase_id, {
        quoteId: request.quote_id, paymentMethodId: request.payment_method_id,
      });
    case "list_events":
      return client.listPurchaseEvents(request.purchase_id, request);
  }
}

export function registerBuyTool(server, client) {
  const commerce = client.commerceOnly;
  server.registerTool("buy", {
    title: commerce ? "FluxA AgenticCommerce" : "Shopify purchase",
    description: "Use search_merchants for a seller name or domain. For listing_only share the homepage and stop. Use search_offers to compare sellers. "
      + "For a fresh search set merchant and omit indexed_offset. Use indexed_offset=0 only for saved listings. "
      + "Compare matching comparison_id values in one market. "
      + "Only use quote_offer if actions includes quote. open_product links are product pages, never checkout URLs. "
      + "Indexed prices are indicative. Never claim a provisional subtotal is a final charge. "
      + "For WooCommerce, open a verified checkout_url in a fresh browser. merchant_gateways describe the store, not agent payment permissions. "
      + "Confirm the seller, variant, quantity, delivery, currency and maximum charge with the buyer. "
      + (commerce
        ? "Money amounts use minor units. Show display_amount, e.g. USD 100 cents means USD 1.00. Use only the quoted payment methods. For Link, follow payment_options if installed. Prefer the agent’s authorized Link OAuth card for Commerce autofill. "
          + "Next offer passkey or one-time Link autofill. Use host checkout only as a last resort before a spend. If declined, pending or uncertain, check the original order. "
          + "For Shopify Wallet checkout a trusted backend uses FluxA Wallet CLI 0.6.7+ and submits the private payment file. "
          + "Keep credentials and payment tokens out of chat and tools. Verify Wallet payments with "
          + "agentic-payment-token status before reporting an order. See https://commerce.fluxapay.xyz/agent.md."
        : "Use list_merchants for test stores, or shop_catalog with exact variant IDs and seller.domain. "
          + "Share checkout links only with the buyer. Confirm only an approved quote. "
          + "Use get_purchase with the same purchase ID after an interrupted confirmation."),
    inputSchema: { request: commerce ? z.union(shoppingRequests) : requestSchema },
  }, async ({ request }) => {
    try {
      const result = await execute(client, request);
      if (request.action === "search_offers") {
        for (const { price } of result.offers) price.display_amount = displayAmount(price.amount, price.currency);
      } else if (request.action === "quote_offer") {
        for (const total of result.totals) total.display_amount = displayAmount(total.amount, result.currency);
      }
      return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      const status = error instanceof CheckoutApiError ? error.status : undefined;
      const message = status >= 400 && status < 500 ? error.message : "The checkout service request failed.";
      const result = { error: message, http_status: status };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  });
}
