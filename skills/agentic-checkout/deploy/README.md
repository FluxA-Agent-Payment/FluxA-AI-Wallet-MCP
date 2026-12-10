# FluxA Shopify checkout pilot

Run one container on the FluxA host. Use the Docker Engine already installed on Amazon Linux 2023. The image pins Python 3.12 and leaves the Amazon Linux system Python in place. Docker supervises the container, publishes its HTTP port on the host loopback interface, and keeps the receipt database in a dedicated host directory. The browser runs in the pinned E2B template. [Amazon Linux Python](https://docs.aws.amazon.com/linux/al2023/ug/python.html) · [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/) · [Docker restart policies](https://docs.docker.com/engine/containers/start-containers-automatically/)

Build the deployment image from a Git revision so the context contains only tracked source. From the repository root:

```sh
revision=$(git rev-parse HEAD)
context=$(mktemp -d)
git archive "$revision" skills/agentic-checkout | tar -xf - -C "$context"
docker build --label "org.opencontainers.image.revision=$revision" \
  -f "$context/skills/agentic-checkout/deploy/Dockerfile" \
  -t "fluxa-shopify-checkout:$revision" "$context/skills/agentic-checkout"
```

Keep `/etc/fluxa-shopify-checkout/runtime.env` readable only by root. Set `E2B_API_KEY`, `CHECKOUT_SERVICE_TOKEN`, `CHECKOUT_E2B_TEMPLATE`, and `CHECKOUT_PREVIEW_STORES` per the [service reference](../references/shopify-e2b-service.md). Omit `CHECKOUT_TEST_URL` to disable all submissions. Create the host state directory with owner UID and GID `10001` and mode `0700`. Preserve this directory across container replacement.

```sh
docker run -d --name fluxa-shopify-checkout --restart unless-stopped \
  --publish 127.0.0.1:8080:8080 --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec \
  --cap-drop ALL --security-opt no-new-privileges \
  --env-file /etc/fluxa-shopify-checkout/runtime.env \
  --mount type=bind,source=/var/lib/fluxa-shopify-checkout,target=/var/lib/fluxa-checkout \
  "fluxa-shopify-checkout:$revision"
```

After start, confirm the image revision and loopback port binding. Call the authenticated catalog and preview routes and verify that the checkout submission route returns HTTP 403. A running container confirms process startup. An E2B preview confirms the configured browser template and its runtime access.

## Checkout QA domain

The QA domain uses the `fluxa-shopify-checkout` remotely managed tunnel in the Cloudflare account that owns `fluxapay-qa.xyz`. When restoring its public routes, use the `ingress` list in [cloudflare-ingress.json](cloudflare-ingress.json) and preserve the other tunnel settings. Validate the file from the skill directory with `cloudflared tunnel --config deploy/cloudflare-ingress.json ingress validate`. Install [cloudflared-fluxa-checkout.service](cloudflared-fluxa-checkout.service) as a separate systemd unit. Place the tunnel-scoped connector token at `/etc/fluxa-shopify-checkout/cloudflare-token` with root ownership and mode `0600` before enabling the unit. Verify connector readiness at `http://127.0.0.1:17881/ready`. [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/) · [Connector monitoring](https://developers.cloudflare.com/tunnel/monitoring/)

The proxied CNAME `checkout.fluxapay-qa.xyz` points to the tunnel UUID's `.cfargotunnel.com` address. The [shopping demo](https://checkout.fluxapay-qa.xyz/shopping-demo/), the purchase APIs, and the `POST /offers/search` and `POST /offers/quote` endpoints use the QA origin at `127.0.0.1:18081`. Connect with the QA service token. The Shopify callback `/webhooks/shopify/orders` uses the webhook service at `127.0.0.1:8080`, where FastAPI verifies Shopify's HMAC on configured shops. [Shopify webhook verification](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries)

The public `/v1/browser-proxy/payments` path uses the production Browser Proxy origin at `127.0.0.1:18083`. Use the production Wallet, CardVault, and S2S token for this path. Follow the [Wallet contract](../references/wallet-browser-handoff.md) and keep the production and QA services on their own persistent SQLite volumes. Pin an E2B template to each image's worker digest. Verify HTTP 401 without the shared bearer and HTTP 422 for an authenticated empty object before coordinating a merchant payment with Wallet.

The [Checkout product site](https://checkout.fluxapay-qa.xyz/) and [guide](https://checkout.fluxapay-qa.xyz/guide/) use `fluxa-checkout-site-qa` at `127.0.0.1:18082`. The static container serves the site source revision recorded in its `com.fluxa.checkout-site.revision` label from a read-only release directory under `/srv/fluxa-checkout-site/releases/`. Verify the home and guide responses and request bytes `0-15` from `/media/agent-checkout.mp4` to check video byte-range support.
