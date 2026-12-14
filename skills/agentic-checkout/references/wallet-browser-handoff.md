# FluxA AgenticCommerce 与 Wallet Browser Proxy v3

受信任的后端运行 FluxA Wallet CLI 0.6.7+，保存付款编号并将 CLI 生成的私有文件直接提交给 Commerce。AI 只接收必要的状态和订单信息。钱包登录凭据和付款令牌始终留在受信任的运行环境内。[付款接入指南](https://commerce.fluxapay.xyz/llms-full.txt)

## 环境配置

应用使用 `https://commerce.fluxapay.xyz/v1` 和 Bearer AppToken，或使用包含 AppToken 的完整地址 `https://commerce.fluxapay.xyz/v1/{app_token}`。已有服务凭据改用 `https://commerce.fluxapay.xyz` 并沿用原路径。

## 付款与回执

1. 买家确认商家、商品、数量、配送、币种和最高金额后，后端用 `fluxa-wallet agentic-payment-token create` 签发付款文件并保存 `paymentId`。使用原始结账链接和稳定的幂等键。
2. 仅在 `token_issued` 且返回新的 `outputFile` 时，后端将私有文件原样 POST 到应用地址下的 `/checkout-payments`。原服务凭据使用 `/v1/checkout-payments`。交付后清理文件。HTTP 202 仅表示受理，需核对响应中的付款编号。
3. 使用 `fluxa-wallet agentic-payment-token status --mandate "$MANDATE_ID" --payment-id "$PAYMENT_ID"` 查询原付款。状态为 `submitted` 且商家订单号、实付金额和币种核对通过后再报告成功。遇到超时、响应丢失或 `reconciliation_required` 时继续查原编号，避免重复支付。

## 既有 Browser Proxy v2 接入

以下配置适用于现有 Wallet 推单集成。新旧域名的搜索、报价、商家登记和付款接口都连接生产，测试使用独立的 QA 环境。

| 配置 | QA Browser Proxy | 公网 Browser Proxy |
| --- | --- | --- |
| Wallet 的 `BROWSER_PROXY_BASE_URL` | 指向接入 QA Browser Proxy 的环境专用地址 | Wallet 已配置的生产 v2 回调地址 |
| Browser Proxy 的 `FLUXA_WALLET_BASE_URL` | `https://walletapi.fluxapay-qa.xyz` | `https://walletapi.fluxapay.xyz` |
| Wallet 的 `BROWSER_PROXY_CALLBACK_BASE_URL` | `https://walletapi.fluxapay-qa.xyz` | `https://walletapi.fluxapay.xyz` |
| Browser Proxy 的 `CARDVAULT_ALLOWED_HOSTS` | `api.cardvault.fluxapay-qa.xyz` | `api.cardvault.fluxapay.xyz` |

| 共用配置 | 用途 |
| --- | --- |
| 双向凭据 | Wallet 和 Browser Proxy 使用所属环境的同一个 `BROWSER_PROXY_S2S_TOKEN`，通过运行时密钥配置交付 |
| 可选 `BROWSER_PROXY_SHOPIFY_HOSTS` | 以空格分隔的 Shopify 自定义结账主机 |
| 可选 `BROWSER_PROXY_SHOPIFY_CHECKOUT_REDIRECTS` | JSON 对象，键为已验证的 `.myshopify.com` 店铺入口，值为同一商户的精确结账域名 |

跨域映射仅用于 Wallet 授权的 Shopify `/cart/c/…` 链接。例如 `{"sample-shop.myshopify.com":"checkout.sample-brand.example"}` 允许该购物车在店铺原域名或指定结账域名打开。通过 Shopify 商家配置或已验证的商家结账链路确认域名归属后再登记。Wallet 仍需授权入口域名。原生 `/checkouts/…` 链接继续绑定原域名和结账会话。发布此配置时同步更新服务镜像和 E2B 浏览器模板。

## 接口与执行

1. Wallet 调用 `POST /v1/browser-proxy/payments`，使用共享 Bearer 和与 `paymentId` 一致的 `Idempotency-Key`。附上 `checkoutUrl`、`expectedAmountMinor`、`currency`、`allowedHosts`、`buyerProfile`、`cardholderName`、`redeem` 和 `callbackUrl`。成功受理返回 HTTP 202 和 `{"accepted":true,"paymentId":"bpp_…"}`。相同请求复用原受理记录，修改载荷返回 409。
2. E2B 应用买家地址后核对 Shopify 最终金额和币种。超额时回报 `aborted / AMOUNT_EXCEEDED` 及页面实付金额。验价通过后使用 CardVault 提供的 `POST /v1/credential-redeem-sessions/{capability}`，空请求体、无认证头。按 CardVault 的 `data.payment_token`、`exp_month`、`exp_year`、`credential_expires_at` 和 `dynamic_value` 读取凭证。只有类型为 `DAVV` 且安全码为 3 或 4 位数字时才填卡。
3. Browser Proxy 向 Wallet 的固定 `POST /v1/browser-proxy/payments/{paymentId}/finalize` 回传 `submitted`、`payment_failed`、`aborted` 或 `reconciliation_required`。成功时回传 Shopify 订单 ID 和实测金额。失败或待对账时，`failureCode` 提供稳定错误码，`failureReason` 提供不超过 500 字符的单行说明。说明由固定错误码和脱敏阶段事件生成。服务持久保存回调结果，超时或上游未确认时按退避策略重发同一结果。提交后未确认的订单沿用原支付 ID 对账。

买家资料和兑换链接仅在当前服务进程和沙箱中使用。数据库保存支付 ID、请求摘要、结账摘要、沙箱 ID、时间、脱敏结果和诊断事件。重启后通过原沙箱取回回执，已发出的支付尝试不会重新提交。 [Wallet 推单实现](https://github.com/FluxA-Agent-Payment/FluxA-AI-Wallet-Service/blob/6c041ee44abd296d2e3bc21ec9d5b817dadb8219/backend/services/vic/browserProxyClient.js) · [CardVault 兑换实现](https://github.com/FluxA-Agent-Payment/FluxA-Card-Vault-Service/blob/4fdfce8a996b15a41c93f1b311ef6c95bbb766ee/internal/apisvc/credential_delivery.go#L116-L196)

## 3DS 联调

将发卡方确认的精确域名加入 Browser Proxy 的 `BROWSER_PROXY_3DS_ISSUER_HOSTS`。Wallet 发起指定交易时，在推单中提供 `threeDSIssuerHost`，值须匹配该配置。E2B 只在本笔付款提交后处理该 HTTPS 域名下带 `autocomplete="one-time-code"` 的验证表单。

1. Wallet 使用现有 S2S Bearer 调用 `GET /v1/browser-proxy/payments?paymentId=...`。验证页就绪后返回 `challengeId`、Unix 秒时间戳 `expiresAt` 和 `status: "awaiting_code"`。HTTP 409 表示当前没有可接续的验证。
2. Wallet 确认验证码对应这笔付款后，使用相同 Bearer 和 URL 发送 `PATCH`，JSON 包含 `challengeId` 和字符串 `code`。HTTP 200 和 `status: "dispatch_started"` 表示已向原浏览器 worker 发送。每个 challenge 只发送一次。验证码仅经进程内存传递。
3. 沿用原 `paymentId` 等待 `finalize`。以 Shopify 订单回执为成功凭据。观察结束时仍未有回执的付款进入 `reconciliation_required`。

## 提交诊断

在 Browser Proxy 的 SQLite 数据库按支付 ID 查询 `browser_proxy_events`。`at_ms` 是 UTC Unix 时间戳（毫秒），`worker_sequence` 有值时表示 E2B 浏览器事件。服务在等待回执期间同步浏览器事件，沙箱关闭后可继续查询已保存的阶段。事件仅含阶段、时间、序号和可选的 HTTP 状态码。

```sql
SELECT at_ms, stage, http_status, worker_sequence
FROM browser_proxy_events
WHERE payment_id = 'bpp_example'
ORDER BY at_ms, id;
```

`pay_click_returned` 表示 Playwright 完成了点击。`checkout_post_sent` 和 `checkout_post_response` 表示提交窗口内观察到的同站 Shopify 结账请求及 HTTP 响应。确认下单以同一结账的 `merchant_receipt` 和订单 ID 为准。`merchant_receipt_timeout` 表示浏览器等不到匹配的商户回执，`host_receipt_timeout` 表示服务等不到 E2B 的终态文件。Wallet 回调字段沿用现有接口。部署时同步更新服务镜像和固定版本的 E2B 模板。

`IDENTITY_INCOMPLETE` 的 `failureReason` 会区分联系邮箱、收货地址、账单地址、账单地址选项和付款表单校验。日志中的 `buyer_billing_address_mismatch.postal_code` 表示 Shopify 返回的账单邮编与授权资料不一致，`buyer_form_invalid.postal_code` 表示浏览器判定邮编字段缺失或无效。日志和回调仅记录失败类型与固定字段名。

Wallet 付款提交后的默认回执等待为 25 秒。Shopify 在窗口内返回同一结账的 `complete_in_progress` 时，记录 `receipt_wait_extended`，从开始观察起最多等待 60 秒。持续处理期间只查询结账状态，付款提交只执行一次。 [Shopify Checkout WebMCP](https://shopify.dev/docs/agents/carts-and-checkout/checkout-webmcp#complete_checkout)

## QA 验收

先在 QA Browser Proxy 入口核对 S2S 鉴权和错误负载拦截。由 QA Wallet 使用获批测试买家、测试 Mandate 和兼容的 Shopify 收单路径发起一笔，核对 Wallet 的 `markedSpent`、Shopify 订单和实付金额。另用低于页面总额的授权限额确认未兑换、未下单，并核对重复推单及回调对账行为。
