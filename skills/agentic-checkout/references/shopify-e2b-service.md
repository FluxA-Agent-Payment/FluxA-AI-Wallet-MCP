# Shopify checkout service

## Offer search and checkout quotes

Use `buy` across the FluxA AgenticCommerce catalog. The Node SDK exposes `searchMerchants`, `searchOffers` and `quoteOffer`. Commerce selects the appropriate source.

For the public catalog, set `CHECKOUT_SERVICE_URL=https://commerce.fluxapay.xyz/v1` and unset `CHECKOUT_SERVICE_TOKEN`. The Node client and standalone MCP server fetch the public AppToken from `GET /catalog/access` on the first request. Keep an issued store or app URL unchanged to stay within its scope.

```sh
npm ci --prefix packages/fluxa-shopify-checkout
export CHECKOUT_SERVICE_URL=https://commerce.fluxapay.xyz/v1
unset CHECKOUT_SERVICE_TOKEN
node packages/fluxa-shopify-checkout/mcp-server.js
```

Connect over stdio. Find the store with `{"request":{"action":"search_merchants","query":"daybreakcoffee"}}`. Use its returned domain in the second call.

```json
{"request":{"action":"search_offers","merchant":"www.daybreakcoffee.com","query":"*","country":"US","currency":"USD","limit":2,"indexed_offset":0}}
```

To browse saved products, call `buy` with `search_offers`, `query: "*"` and `indexed_offset: 0`. Pass each `next_indexed_offset` back as `indexed_offset` with unchanged filters until it is null. Omit the offset and pass the exact `merchant` for a live lookup. Check `price_status` on each offer. A live lookup can still return indexed prices. Commerce can add newly observed products and update variants in automatically discovered public catalogs during live searches. The shopping agent needs no catalog write access.

| MCP action | HTTP | Input | Result |
| --- | --- | --- | --- |
| `search_merchants` | `POST /merchants/search` | Optional `query`, `limit`, `after` | Pass `next` as `after`. For `listing_only: true`, show the storefront at `store_url`. There is no verified offer to quote. |
| `search_offers` | `POST /offers/search` | `query`, `country`, `currency`, optional `merchant`, `brand`, `in_stock`, `sort`, `max_amount`, `limit`, `indexed_offset` | Offers with merchant, variant title or options when supplied, availability, and a reference price. `partial` indicates that some catalogs could not be searched. |
| `quote_offer` | `POST /offers/quote` | `offer_id`, `quantity`, `request_id`, optional `email`, `delivery`, `fulfillment_option_id` and `checkout_id` | Merchant terms, currency, totals, checkout status, and the merchant's `checkout_url` when available. |

Append each shopping path to `https://commerce.fluxapay.xyz/v1` with a Bearer AppToken or to `https://commerce.fluxapay.xyz/v1/{app_token}` without an Authorization header. Both the AppToken and the complete App Base URL may be shared publicly. Existing service clients use `https://commerce.fluxapay.xyz` with their private service bearer and original paths. MCP accepts each action inside its `request` object. [API reference](https://commerce.fluxapay.xyz/llms-full.txt)

1. Choose an `offer_id` whose `actions` include `quote`. For `needs_information`, ask for the missing fields and update the same checkout. An offer can start a new checkout for 15 minutes.
2. Generate a UUID for `request_id`. If the same call is retried, keep that UUID and its original input. To refresh or add delivery details to the same merchant session, use its `checkout_id` and a new `request_id` with the same offer and quantity. Use an ISO country code in `delivery.country`, plus any available `postal_code`, `region`, `city`, `address1`, `address2`, `first_name`, `last_name`, and `phone`. Search again when the shipping country changes. Shop Catalog uses region and postal code as market hints. The merchant page collects the full address for those sessions.
3. Use the returned currency and totals. If `amount_provisional` is true, the merchant can still change the amount or require additional information. Show the original HTTPS `checkout_url` only to the buyer. It opens the merchant's checkout and carries that session's state.

[UCP profile and discovery](https://ucp.dev/2026-08-25/specification/overview/) · [UCP checkout handoff](https://ucp.dev/2026-08-25/specification/shopping/checkout/#continue-url)

## Register Shopify merchants

Production registration writes to the production catalog. Registration requires the onboarding backend's private `X-API-Key`.

```sh
printf 'X-API-Key: %s\n' "$CHECKOUT_MERCHANT_ADMIN_API_KEY" | \
  curl -q --fail-with-body -H @- https://commerce.fluxapay.xyz/v1/admin/merchants \
  -H 'Content-Type: application/json' \
  -d '{"shop_domain":"r0rd1x-ks.myshopify.com","name":"AgentMarket"}'
```

Submit a lowercase Shopify hostname and a display name. Use the ASCII `xn--` form for an internationalized hostname. The service verifies the shop's UCP catalog discovery and saves the registration before returning HTTP 200 with `shop_domain`, `name`, and `status: "active"`. Retrying with the same shop and name returns the same receipt. An existing domain with a different name returns 409. Invalid input or unsupported UCP discovery returns 422. Upstream failures return 502 or 504 and can be retried.

Use `search_offers` in the same environment to confirm registration. For AgentMarket, search for `Image Generation Deposit` in the US market with USD and check the seller domain.

## Agent checkout with a browser card

After buyer approval, use FluxA Wallet CLI 0.6.7+ from a trusted backend. Run `fluxa-wallet agentic-payment-token create` and save the payment ID before submitting the private output file. Pass the unchanged bytes and saved ID to `startWalletCheckout({ handoff, paymentId })`. MCP exposes search and quote on Commerce. Keep Wallet credentials, private payment files and payment tokens out of model context. HTTP 202 acknowledges acceptance. Check the original ID with `fluxa-wallet agentic-payment-token status` and verify the order ID, amount and currency. [Wallet Browser Proxy v3 contract](wallet-browser-handoff.md)

## Purchase from the Shop catalog

The following catalog, purchase and test workflows apply to separately configured Checkout instances. Use the public Commerce endpoints above for production shopping.

Use `POST /catalog/search` for keyword discovery or `POST /catalog/lookup` with `{url,country,currency}` for a storefront link. Both return Shop catalog offers. Select an available variant and preserve its exact `id` and `seller.domain`. The variant ID can include attribution parameters.

Create a purchase with `POST /purchases` using `{request_id,channel:"shop_catalog",merchant,items,country,currency}`. Send `items` as a map from exact variant GIDs to quantities. A purchase covers one merchant. The same request ID and terms can be retried. Change items while the cart is a draft. Request `POST /purchases/{id}/quote` with `{}` to open the merchant checkout. Reopening that purchase uses its existing Shopify checkout.

Show Shopify's totals, disclosures and policy links. The final currency may differ from the request. A quote with `amount_provisional:true` can change on the merchant's page. If the result requires `merchant_checkout`, give the buyer the original `continue_url` so they can finish with the merchant's supported methods. Share this URL only with that buyer. `GET /purchases/{id}` checks the original checkout and records an order only when Shopify returns `completed` and a valid order ID. The SDK and MCP expose the same operations. [Shop catalog](https://shop.dev/docs/tools) · [Shop checkout](https://shop.dev/docs/checkout)

An application that has a production Shopify OAuth client can wire `create_app(purchase_shop_session=...)`. Supply a `ShopSession` containing the signed-in shopper's stable subject and the Shop OAuth access token. Link the purchase UUID to the authenticated shopper in the calling application before opening checkout. Open the checkout with that session from the start. The service is a trusted internal API and its service token belongs on the application server. Keep the Shop token and payment instruments server-side.

When Shopify returns a ready checkout and an identifiable Shop Pay payment method, the service includes `quote.payment_methods`. Present the exact current terms and let the buyer select a method. Confirm with `{quote_id,payment_method_id}`. The service rechecks the terms, claims the approval atomically, and calls `complete_checkout` once. For lost or ambiguous payment responses, read the existing purchase. Shopify can still require merchant checkout for verification or payment. This integration expects Shopify-offered Shop Pay instruments. [Shop authentication](https://shop.dev/docs/authentication) · [Shop payment completion](https://shop.dev/docs/checkout#complete-a-checkout)

## E2B test purchase demo

Open `/shopping-demo/` on the isolated QA instance and use the matching QA service token. Both public hostnames route shopping and merchant registration to production. It offers Shop catalog checkout alongside configured E2B test stores. After connecting, rediscover an existing purchase by opening its demo URL with `?purchase=<purchase-UUID>`. An agent can use the same workflow through the Node SDK, HTTP, or the MCP `buy` tool. The first step can be a keyword search through Shop MCP or resolution of a configured Shopify store's product URL. Discovery can return stores that have no test-payment integration. Use `GET /purchase-merchants` to determine which configured stores can accept a purchase.

| Step | HTTP | SDK |
| --- | --- | --- |
| Find a product | `POST /catalog/search` or `POST /purchase-products/resolve` with `{url,country}` | `searchCatalog`, `resolvePurchaseProduct` |
| Check merchant eligibility | `GET /purchase-merchants` | `listPurchaseMerchants` |
| Create or edit a cart | `POST /purchases` with `{request_id,merchant,items,country}`; `PUT /purchases/{id}/cart` with `{items}` | `createPurchase`, `updatePurchaseCart` |
| Request a payable quote | `POST /purchases/{id}/quote` with `{}` or current `shipping_options` | `quotePurchase` |
| Submit the approved quote | `POST /purchases/{id}/confirm` with `{quote_id}` | `confirmPurchase` |
| Read the order and events | `GET /purchases/{id}`, `GET /purchases/{id}/events?after=0` | `getPurchase`, `listPurchaseEvents` |

The UUID used as `request_id` is the purchase ID. Reuse it with the same create request after a timeout. Variant IDs in `items` are native Shopify numeric IDs and quantities are integers. A cart belongs to one Shopify checkout. If incomplete delivery selection prevents a final quote, use the returned group IDs and send `shipping_options` as a map of each group ID to `{selected_option_id}`. The selection applies to the checkout that issued those IDs. Show the final items, delivery selection, currency, and native total to the buyer or evaluate them against their prior authorization before confirmation. The confirmation includes the exact quote ID and the E2B session remains bound to the checkout through submission. Shopify's ordinary review control runs within that approval.

Read the same purchase on `preparing`, `submitting`, or `reconciliation_required`. For an expired or edited quote, request a current one before sending confirmation. For a submission with unknown outcome, keep the same purchase and await a matching receipt. `submitted` includes a Shopify order ID. Subsequent verified merchant events can report `order_status` and tracking. Only the internal service token may call the write APIs. Keep it in trusted application code.

Configure `CHECKOUT_PURCHASE_STORES` as JSON keyed by the store's permanent `myshopify.com` domain. Each entry supplies the `gateway`, synthetic `profile`, and fixture `card`. Optional fields are `products` (display fixtures with `variant_id`, `title`, `country`, and `currency`), `checkout_host`, `network_hosts`, and `storefront_token`. Use optional `profiles` keyed by market country to select from multiple synthetic addresses. Include a shipping address in `profile.delivery` for physical checkouts and use the same country as the request. Use `profile.billing` to supply independent billing details. `create_app(purchase_credentials=...)` loads a buyer profile for the purchase, merchant, and country. `create_app(purchase_card=...)` supplies the card. The service asks the provider for a card only after approving a current quote. It accepts only the gateway's test-card numbers and a synthetic identity.

For signed merchant events, configure `CHECKOUT_ORDER_WEBHOOKS` as JSON keyed by permanent shop domain with `checkout_host` and app client `secret` in each entry. Subscribe to `orders/create`, `orders/paid`, `orders/fulfilled`, `fulfillments/create`, and `fulfillments/update`. Point the test shop's topics to `/webhooks/shopify/orders`. For callbacks to your own app, set `CHECKOUT_PURCHASE_EVENT_URL` and `CHECKOUT_PURCHASE_EVENT_SECRET`. Each callback carries the durable event ID in `X-FluxA-Event-ID` and the hex HMAC-SHA256 of the exact request body in `X-FluxA-Signature`. Acknowledge with 2xx and deduplicate by event ID. Consumers can also poll with the last seen ID. Delivery retries until acknowledgement. [Shopify Storefront Cart API](https://shopify.dev/docs/api/storefront/2026-10/mutations/cartCreate) · [Shopify Checkout WebMCP](https://shopify.dev/docs/agents/carts-and-checkout/checkout-webmcp) · [Shopify webhook verification](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries)

Start the MCP server with `node packages/fluxa-shopify-checkout/mcp-server.js` using `CHECKOUT_SERVICE_URL` and `CHECKOUT_SERVICE_TOKEN`. The terminal demo uses these variables and shows the final amount before requesting approval.

```bash
node packages/fluxa-shopify-checkout/examples/purchase-test.mjs --approved-test STORE VARIANT COUNTRY [QUANTITY]
```

## Direct approved-checkout integration

The direct integration supports product discovery and anonymous cart and quote creation through Shop MCP. It also supports checkout previews and approved test payments in fresh E2B Chromium sessions. For test submission, the caller owns building the cart, presenting the items and total to the buyer, and obtaining approval.

The service prepares guest checkout with native Shopify card fields on configured test stores, including custom checkout domains. It supports a separate billing address and Shopify's one-page and three-page layouts. The purchase approval covers the ordinary order review within the same checkout. Merchant sign-in, express wallets, third-party payment forms, and interactive verification are outside the automated flow. The service uses synthetic identities and documented gateway test cards.

## API

Send `POST /checkouts/{approval_id}` with the service bearer token and an empty body. The purchase coordinator supplies the approval UUID. It must bind the exact checkout URL and cart the buyer approved, the final total and currency, the approved delivery options and card reference, and an expiration. Use a fresh checkout whenever the buyer changes the cart or delivery terms. The service accepts Shopify's `/cart/c/…` link or an open `/checkouts/…` link. It resolves a cart link inside E2B before claiming the canonical checkout and sending payment data. By default the two URLs use the same host. Set the test store's `checkout_host` if they use different trusted hosts. [Storefront Cart API](https://shopify.dev/docs/storefronts/headless/building-with-the-storefront-api/cart/manage#step-7-retrieve-a-checkout-url)

The calling service wires three synchronous adapters into `checkout_service.api.create_app`. Treat them as read-only. The service gives approval lookup ten seconds and gives profile plus card lookup a separate ten seconds. Set network timeouts in the adapters so a failed request releases its worker thread.

| Adapter | Returns |
| --- | --- |
| `authorize(approval_id)` | `CheckoutGrant(checkout_url, items, total_minor_units, currency, expires_at, shipping_options)` for an approved purchase. Pass `items` as a map of variant IDs to integer quantities, `total_minor_units` as an integer such as `1234` for USD 12.34, `currency` as an uppercase code, and expiration as Unix seconds. For each shipping group include its ID as a key in `shipping_options` and a value with `selected_option_id` and, when applicable, `selected_option_details`. Use an empty map for digital orders. |
| `credentials(approval_id)` | Synthetic `email` at `example.com` and approved `delivery` and `billing` address objects. Use ISO 3166-1 alpha-2 country codes, Shopify region codes where applicable, and E.164 phone numbers. Supply `address2` or `company` when the merchant requires that information. Set `billing.same_as_delivery` to `true` to use the delivery address. To use a different address, supply its approved fields in `billing` with `same_as_delivery: false`. Supply a `storefront_password` for a password-protected test store. |
| `card(approval_id)` | Gateway test-card fields `card_number`, `exp` in MM/YY format, `cvc`, and `name`. Optional `postal` and `country` come from the approved billing profile when available. |

| Response | Meaning |
| --- | --- |
| `submitted` | The same checkout returned a completed Shopify receipt with the approved total and currency, plus the returned `order_id`. Use the merchant order record to establish payment status. |
| `payment_failed` | The checkout displayed a card decline. |
| `manual_verification` | The checkout required verification or unapproved consent. The automated attempt ended before submission. |
| `payment_method_unavailable` | The checkout did not offer Shopify-hosted guest card entry. |
| `reconciliation_required` | Payment may have been submitted. Poll the existing approval with GET. A matching sandbox receipt or signed Shopify order event can resolve it. |
| `cart_mismatch`, `total_mismatch`, `checkout_not_ready`, `checkout_unavailable`, `identity_incomplete`, `unsupported_checkout`, `payment_fields_incomplete`, `approval_expired`, `test_data_required` | The checkout failed a pre-submit condition. |
| `browser_unavailable`, `credentials_unavailable` | A prerequisite failed before any payment input reached the worker. Retry with the same approval while it is valid. |
| HTTP 202 with `processing` | The attempt still holds the submission claim. Call again with the same approval UUID to read the result. |
| HTTP 409 | Another approval already claimed the Shopify checkout token. |

Keep the SQLite database on persistent local storage for this single-server service. The API records an attempt before looking up prerequisites. Before dispatch, it claims the canonical checkout and records the sandbox ID in the same SQLite transaction. The worker writes a sanitized receipt inside the sandbox. The API commits the result to SQLite before closing the sandbox, and GET can recover the receipt while the sandbox still exists. The sandbox has private ingress, exact host egress rules and a 180-second kill deadline. The database stores checkout token digests, approved cart and amount, sandbox IDs and sanitized results. For Wallet Browser Proxy, the short-lived redemption capability passes to the worker through ephemeral sandbox stdin. Synthetic test card fields use the test checkout channel.

If E2B's sandbox creation response times out, the service retries creation once with the same E2B idempotency key. The startup window is at most 45 seconds and ends earlier if the purchase approval expires. If startup still fails, the attempt returns `browser_unavailable` and can be retried with the same approval. A payment with an unknown result still requires receipt recovery through the original approval. [E2B idempotent sandbox creation](https://docs.e2b.dev/sandbox/idempotency)

For recovery after the sandbox expires, subscribe the test store's Shopify app to `orders/create` using API version `2026-10`. Send HTTPS deliveries to `POST /webhooks/shopify/orders` and configure `create_app(order_webhooks={shop_domain: (checkout_host, app_client_secret)})`. The service verifies the raw-body HMAC and binds the test order by checkout token, configured host, items, currency and original presentment total. Duplicate deliveries leave the stored receipt intact. If Shopify cannot supply a matching event and the sandbox is gone, the attempt remains `reconciliation_required`. [Shopify webhook verification](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries) · [Orders webhook payload](https://shopify.dev/docs/api/webhooks/latest)

## Discover products and create a quote with the SDK

The Node.js and TypeScript SDK lives in `packages/fluxa-shopify-checkout`. It uses the checkout service bearer token. Keep the client in server-side code.

Call `searchCatalog({ query, country, currency, limit, cursor })` or `POST /catalog/search` to discover Shopify products. Supply uppercase country and currency codes. Use the returned cursor unchanged for the next page with the same query and market. Search sends the query and market to Shopify and requires no buyer credentials. Availability and price can change. [Shop MCP search](https://shop.dev/docs/search)

| SDK method | Private API | Input |
| --- | --- | --- |
| `createCart` | `POST /native/carts` | The exact `seller.domain`, the selected variants and quantities, buyer country and currency codes, and an idempotency UUID. Use `merchant`, `items: [{ variantId, quantity }]`, `country`, `currency`, and `idempotencyKey` in the SDK. |
| `createCheckoutQuote` | `POST /native/checkout-quotes` | The same merchant, the `cart_ref` returned by cart creation, and a second idempotency UUID. Use `merchant`, `cartRef`, and `idempotencyKey` in the SDK. |
| `getCheckoutQuote` | `POST /native/checkout-quotes/read` | The same merchant and the `checkout_ref` returned by quote creation. Use `merchant` and `checkoutRef` in the SDK. |

Use each variant ID exactly as returned by Shopify, including attribution parameters. A cart and its checkout belong to one merchant. HTTP request bodies use `variant_id`, `idempotency_key`, `cart_ref`, and `checkout_ref` for the corresponding SDK fields. Create a cart or checkout when the shopper requests one. Use a stable UUID per create operation and reuse it only with the identical request. A transport failure can leave the result unknown. The service makes one upstream call per request. [Shop MCP tool reference](https://shop.dev/docs/tools) · [Shop MCP retries](https://shop.dev/docs/errors)

Use the returned items and Shopify’s labeled totals in their original order. Amounts are in minor units of the returned `currency`. Show Shopify’s warnings and policy links. Quotes report Shopify’s checkout `status` and `amount_provisional`. An incomplete checkout or one requiring buyer input can still show a total that excludes delivery or tax. Use the latest `continue_url` for buyer review and completion. Shopify may return a new URL for the same checkout. [Shop MCP carts and checkout](https://shop.dev/docs/checkout)

Keep the service token, `cart_ref` and `checkout_ref` in trusted server code. Keep the references and `continue_url` out of logs and analytics. Share the unchanged `continue_url` only with the shopper it belongs to. The native quote routes use the hosted Shop MCP contract pinned to `2026-07-28`. The E2B test submission API uses a separately approved test-store checkout. [Shop MCP quickstart](https://shop.dev/docs/quickstart)

## Preview with the SDK

```js
import { ShopifyCheckoutClient } from "./packages/fluxa-shopify-checkout/index.js";

const checkout = new ShopifyCheckoutClient({
  baseUrl: "http://127.0.0.1:8080",
  token: process.env.CHECKOUT_SERVICE_TOKEN,
});

const preview = await checkout.preview({
  merchant: "shop.example.com",
  variantId: "12345678901234",
  country: "CA",
  quantity: 1,
});
console.log(preview);
```

`preview` opens the store's advertised Shopify Cart and Checkout Permalink and reads checkout in a disposable browser. It creates an anonymous cart and stops at the checkout page. Pass the optional `country` to request Shopify's market and currency for a two-letter country code. Configure `CHECKOUT_PREVIEW_STORES` as a JSON object keyed by exact merchant hostname. Each entry has the store's advertised `permalink_endpoint` and optional `network_hosts` for checkout assets. With preview stores configured, the smoke app can start with the common service environment and no `CHECKOUT_TEST_URL`. This mode disables order submission. [Shopify Cart and Checkout Permalinks](https://shopify.dev/docs/agents/carts-and-checkout/permalinks).

| Preview status | Evidence |
| --- | --- |
| `preview_ready` | Shopify WebMCP returned the requested variant and quantity, plus the current total and currency in minor units. |
| `checkout_reached` | The worker read the checkout page. The result contains any visible line titles, quantities, and total it could read, plus the status of the WebMCP read. |
| `cart_mismatch` | Shopify reported a variant or quantity different from the request. |

Preview totals are snapshots. Shipping, tax, market or buyer details can change them. `preview_ready` includes a WebMCP quote, while `checkout_reached` reports what the browser could read on the page. Use `submitApprovedTest(approvalId)` with a separately approved test-store checkout URL. If its HTTP response is lost, use `getAttempt(approvalId)` with the same UUID. If the service has no record yet, reuse the same UUID on POST so a concurrent request and retry share the same claim. For `processing` or `reconciliation_required`, keep checking the existing attempt. [Shopify Checkout WebMCP](https://shopify.dev/docs/agents/carts-and-checkout/checkout-webmcp)

## Run the pre-approved test checkout demo

Use a dedicated instance of the smoke app and a fresh checkout at an owned Shopify development store or a Shopify Payments store with test mode enabled. Prepare the checkout with the approved items, delivery terms, and final total. Use the Storefront Cart API checkout URL or an open Shopify checkout URL. The server loads one approval and supplies a synthetic profile and test card before the SDK caller runs. The browser fills Shopify's native card fields. `create_app(card=...)` is the integration point for Card Vault. [Shopify development stores](https://shopify.dev/docs/apps/build/stores/development-stores) · [Shopify Payments test mode](https://help.shopify.com/en/manual/payments/shopify-payments/testing-shopify-payments)

Run from the skill directory with Python 3.12. Supply the E2B project key through the service environment. Reuse a pinned template for this checkout worker source or build it if needed.

```bash
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-service.txt
export PYTHONPATH="$PWD/scripts"
python -m checkout_service.template TEAM/fluxa-shopify-checkout
```

Set the service environment using the table below. The API checks the pinned template's browser source digest before starting a worker.

| Environment variable | Value |
| --- | --- |
| `E2B_API_KEY` | Private key for the E2B project that owns the template |
| `CHECKOUT_E2B_TEMPLATE` | Exact `TEAM/fluxa-shopify-checkout:<build-UUID>` reference from the build |
| `CHECKOUT_SERVICE_TOKEN` | Private bearer token, 32 or more characters |
| `CHECKOUT_ATTEMPTS_DB` | Absolute path on persistent storage |
| `CHECKOUT_PREVIEW_STORES` | Optional JSON object of configured preview stores, with their Shopify permalink endpoints and supplemental hosts |
| `CHECKOUT_APPROVAL_ID` | Stable UUID for this approved attempt |
| `CHECKOUT_TEST_URL`, `CHECKOUT_TEST_ITEMS`, `CHECKOUT_TEST_TOTAL_MINOR_UNITS`, `CHECKOUT_TEST_CURRENCY`, `CHECKOUT_TEST_EXPIRES_AT` | Checkout link, variant-to-quantity JSON map, exact amount in minor units, currency and approval expiry in Unix seconds |
| `CHECKOUT_TEST_DELIVERY` | Synthetic address JSON with names, street, and an ISO country code in `country`. Supply `city`, `state`, `postal`, and an E.164 `phone` as required by the checkout. |
| `CHECKOUT_TEST_SHIPPING_OPTIONS` | JSON mapping of approved shipping group IDs to selected option IDs and details. Defaults to `{}` for digital orders. |
| `CHECKOUT_TEST_BILLING` | Optional synthetic address JSON with `same_as_delivery: false` and the approved billing address fields. The default is `{"same_as_delivery": true}`. |
| `CHECKOUT_TEST_GATEWAY`, `CHECKOUT_TEST_CARD` | `shopify_test_gateway` with `1` for success or `2` for decline, or `shopify_payments` with the documented success or generic decline test number |
| `CHECKOUT_TEST_STOREFRONT_PASSWORD` | Storefront password for a protected test store |
| `CHECKOUT_TEST_NETWORK_HOSTS` | Space-delimited exact supplemental hostnames for the test checkout. Defaults to `cdn.shopify.com`; the merchant checkout host and Shopify card origin are included automatically. |
| `CHECKOUT_TEST_CHECKOUT_HOST` | Optional trusted checkout hostname if the cart link redirects to a different host. |
| `CHECKOUT_TEST_WEBHOOK_SHOP`, `CHECKOUT_TEST_WEBHOOK_SECRET` | The Shopify permanent `myshopify.com` domain and app client secret for signed test-order recovery. Supply both to enable recovery after sandbox expiry. |

```bash
uvicorn checkout_service.smoke:app --factory --host 127.0.0.1 --port 8080
```

From the repository root, run the SDK example in a second shell with Node.js 18 or newer. Set `CHECKOUT_SERVICE_TOKEN` and `CHECKOUT_APPROVAL_ID` to the service's values. Set `CHECKOUT_SERVICE_URL` if the service uses a different address.

```bash
node packages/fluxa-shopify-checkout/examples/approved-test.mjs
```

The SDK submits the approval UUID once. If the response is interrupted or the receipt is pending, it reads that same attempt for up to three minutes. It prints the status and, once submitted, the Shopify order ID. A result other than `submitted` exits with code 1. Use the same approval UUID to inspect or repeat the same checkout. The demo runs over loopback. An unresolved attempt requires a signed order webhook once its sandbox expires.

| Acceptance check | Evidence |
| --- | --- |
| Preview | Use the SDK and pinned template. Confirm `preview_ready` and the requested variant, quantity and currency. Confirm a template from different source fails before worker launch. |
| Approved checkout | Record the E2B template build and returned Shopify order ID. In Shopify Admin, verify one order with test mode, the approved product and quantity, the expected total and currency, and the expected financial status. |
| Transport or prerequisite failure | Retry the same approval after a card-vault timeout. Interrupt the result stream after dispatch, restart the HTTP service, and verify GET returns the same order from the sandbox receipt or a signed Shopify order event. |
| Repricing | Approve an amount different from the final total. Confirm `total_mismatch` and no Shopify order. |
| Decline | Use a fresh checkout and the gateway's decline fixture. Confirm the service returns a decline or requests reconciliation according to Shopify's response, and the merchant has no paid order. |
| Duplicate request | Repeat the request with the original approval UUID. Confirm the same result and a single Shopify order. |

The local Chromium fixture exercises the same browser entry points. It checks that the native review control opens the review page and the approved checkout sends one final payment request. Review fixtures cover changed totals, checkout IDs, addresses, and interactive verification. Use the hosted acceptance case to establish the Shopify order record on a configured test store.

```bash
python -m pip install -r requirements-browser.txt
PLAYWRIGHT_BROWSERS_PATH="$PWD/.venv/browsers" python -m playwright install chromium --only-shell
PLAYWRIGHT_BROWSERS_PATH="$PWD/.venv/browsers" python -m unittest discover -s tests -p test_hosted_browser.py
```

## Implementation decision

The worker uses Shopify Checkout WebMCP to update guest contact, delivery, and billing and to advance information and shipping steps when Shopify exposes them. It binds each transition to the same checkout token and Shopify checkout ID. Market URL changes can preserve this identity. The service preserves existing discounts, selects only approved delivery options, verifies both addresses independently, and checks the selected native checkout controls. It reads the same checkout back if an update reply fails, since Shopify may already have applied the change. The address comparison allows formatting differences and a Shopify-derived region when the approved address omitted one. A supplied region, street, unit, or postal identifier must match. Shopper-supplied required fields and eligible payment methods depend on the merchant.

For a direct-card checkout, the worker selects the native card method when needed. It requires the approved cart, final amount, addresses, and payment controls before and after entering card details. If the confirmed native control opens order review, the worker uses that control once. At the same checkout's review URL it rechecks the checkout ID, cart, addresses, selected delivery options, amount, approval expiry, and final native payment control. An interactive challenge or a changed approval term stops final submission. The worker uses the final payment control once and checks the merchant's order receipt. An unknown outcome requires reconciliation. [Shopify Checkout WebMCP 2026-08-25](https://shopify.dev/docs/agents/carts-and-checkout/checkout-webmcp), [Shopify address formats](https://github.com/Shopify/worldwide/tree/v2.0.1/data/regions), [Shopify confirmation step](https://help.shopify.com/en/manual/checkout-settings/order-processing#require-a-confirmation-step-before-checking-out).

Wallet checks the payment mandate and sends a short-lived CardVault capability. The pinned HTTPX client enforces TLS and a request deadline when the E2B worker redeems it after verifying the final Shopify quote. The card credential remains inside the worker and the Shopify hosted card fields. [HTTPX streaming](https://www.python-httpx.org/async/#streaming-responses) · [Visa VIC workflows](https://developer.visa.com/docs/visa-intelligent-commerce/workflows)

E2B's maintained [in-sandbox Playwright example](https://github.com/e2b-dev/e2b-cookbook/tree/main/examples/playwright-in-e2b) establishes the runtime pattern. This service uses the MIT-licensed E2B Python SDK and the Apache-2.0 Playwright Python image pinned by digest. The template packages the existing Shopify adapter and avoids installing browsers during a checkout attempt. Exact E2B build references pin the worker used in each environment. [E2B template build references](https://docs.e2b.dev/template/tags#referencing-a-specific-build), [E2B egress rules](https://docs.e2b.dev/network/internet-access), [Playwright Python images](https://playwright.dev/python/docs/docker).

SQLite transactions provide checkout ownership and receipt storage for a single service host. E2B reconnect covers an interrupted response while the sandbox remains active. For configured test stores, Shopify's signed order webhook supports recovery after sandbox expiry. It correlates the receipt using a checkout token digest. The pinned public-domain `iso4217` data supplies the minor-unit exponent for the webhook's decimal presentment amount. [SQLite transactions](https://www.sqlite.org/lang_transaction.html) · [Shopify webhook verification](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries) · [ISO 4217 dependency](https://pypi.org/project/iso4217/1.16.20260101/)

Native Playwright alone would reuse the adapter but would leave browser isolation, cleanup, and egress with the FluxA server. E2B's Kernel example introduces a second browser service and CDP integration. Shopify Checkout MCP lets eligible agents complete checkout with a trusted UI credential and gives general-access callers a buyer handoff, so it requires a different integration and eligibility contract for server-side submission. [E2B remote browser integration](https://docs.e2b.dev/use-cases/remote-browser), [Shopify Checkout MCP](https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp).
