# FluxA Wallet Browser Proxy v2

Wallet 发起并管理已授权的 VIC 支付。Browser Proxy 在 E2B 浏览器内执行 Shopify 网页结账。优先传入 Shopify Storefront API 返回的 `checkoutUrl`（`/cart/c/…`，保留查询参数）。E2B 打开链接后绑定同一商户的原生结账会话。服务也接受可在新浏览器直接使用的原生 `/checkouts/…` 链接。支持 `*.myshopify.com` 和部署方配置的 Shopify 自定义结账域名。

## QA 配置

| 配置 | 值 |
| --- | --- |
| Wallet 的 `BROWSER_PROXY_BASE_URL` | `https://checkout.fluxapay-qa.xyz` |
| Browser Proxy 的 `FLUXA_WALLET_BASE_URL` | `https://walletapi.fluxapay-qa.xyz` |
| Wallet 的 `BROWSER_PROXY_CALLBACK_BASE_URL` | `https://walletapi.fluxapay-qa.xyz` |
| Browser Proxy 的 `CARDVAULT_ALLOWED_HOSTS` | `api.cardvault.fluxapay-qa.xyz` |
| 双向凭据 | 同一个 QA `BROWSER_PROXY_S2S_TOKEN`，通过运行时密钥配置交付 |
| 可选 `BROWSER_PROXY_SHOPIFY_HOSTS` | 以空格分隔的 Shopify 自定义结账主机 |

## 接口与执行

1. Wallet 调用 `POST /v1/browser-proxy/payments`，使用共享 Bearer 和与 `paymentId` 一致的 `Idempotency-Key`。附上 `checkoutUrl`、`expectedAmountMinor`、`currency`、`allowedHosts`、`buyerProfile`、`cardholderName`、`redeem` 和 `callbackUrl`。成功受理返回 HTTP 202 和 `{"accepted":true,"paymentId":"bpp_…"}`。相同请求复用原受理记录，修改载荷返回 409。
2. E2B 应用买家地址后核对 Shopify 最终金额和币种。超额时回报 `aborted / AMOUNT_EXCEEDED` 及页面实付金额。验价通过后使用 CardVault 提供的 `POST /v1/credential-redeem-sessions/{capability}`，空请求体、无认证头。按 CardVault 的 `data.payment_token`、`exp_month`、`exp_year`、`credential_expires_at` 和 `dynamic_value` 读取凭证。只有类型为 `DAVV` 且安全码为 3 或 4 位数字时才填卡。
3. Browser Proxy 向 Wallet 的固定 `POST /v1/browser-proxy/payments/{paymentId}/finalize` 回传 `submitted`、`payment_failed`、`aborted` 或 `reconciliation_required`。成功时回传 Shopify 订单 ID 和实测金额。服务持久保存回调结果，超时或上游未确认时按退避策略重发同一结果。提交后未确认的订单沿用原支付 ID 对账。

买家资料和兑换链接仅在当前服务进程和沙箱中使用。数据库仅保存支付 ID、请求摘要、结账摘要、沙箱 ID、时间及脱敏结果。重启后通过原沙箱取回回执，已发出的支付尝试不会重新提交。 [Wallet 推单实现](https://github.com/FluxA-Agent-Payment/FluxA-AI-Wallet-Service/blob/6c041ee44abd296d2e3bc21ec9d5b817dadb8219/backend/services/vic/browserProxyClient.js) · [CardVault 兑换实现](https://github.com/FluxA-Agent-Payment/FluxA-Card-Vault-Service/blob/4fdfce8a996b15a41c93f1b311ef6c95bbb766ee/internal/apisvc/credential_delivery.go#L116-L196)

## QA 验收

先核对公网入口的 S2S 鉴权和错误负载拦截。由 Wallet 使用获批测试买家、测试 Mandate 和兼容的 Shopify 收单路径发起一笔，核对 Wallet 的 `markedSpent`、Shopify 订单和实付金额。另用低于页面总额的授权限额确认未兑换、未下单，并核对重复推单及回调对账行为。
