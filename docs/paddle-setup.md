# Paddle setup for orraah.com

This document configures Paddle end-to-end for the current store and webhook implementation.

## What is already wired in code

- Frontend overlay checkout: [app/store/checkout/[product]/page.tsx](app/store/checkout/[product]/page.tsx)
- Product to Paddle price mapping: [lib/products.ts](lib/products.ts)
- Webhook verification, founder fulfillment, and confirmation email: [app/api/webhook/route.js](app/api/webhook/route.js)
- Founder slot availability API: [app/api/founder-slots/route.js](app/api/founder-slots/route.js)

## 1) Paddle dashboard setup

1. Create products and one-time prices in Paddle for each paid SKU.
2. Copy each Paddle price ID (must start with pri_).
3. Update the corresponding paddlePriceId entries in [lib/products.ts](lib/products.ts).
4. Create a live client-side token for production checkout.
5. Create a live API key for production mode.
6. Configure notifications endpoint:
   - URL: https://your-domain.com/api/webhook
   - Events: transaction.completed and transaction.paid
7. Copy the notification signing secret.

## 2) Environment variables

Set these in your deployment host and in local .env.local for local testing.

Public client vars:

```dotenv
NEXT_PUBLIC_PADDLE_ENVIRONMENT=production
NEXT_PUBLIC_PADDLE_CLIENT_TOKEN=live_your_paddle_client_side_token_here
NEXT_PUBLIC_PADDLE_PW_CUSTOMER=
```

Server vars:

```dotenv
PADDLE_API_KEY=pdl_live_api_key_here
PADDLE_WEBHOOK_SECRET=pdl_ntfset_signing_secret_here
RESEND_API_KEY=re_your_resend_api_key
PLANETS_API_URL=https://api.orraah.com
```

Optional droplet persistence:

```dotenv
ORDER_DB_URL=https://your-domain.com/api/founder-orders
ORDER_DB_TOKEN=replace_with_long_random_secret
PADDLE_FORWARD_SHARED_SECRET=replace_with_forward_shared_secret
ORDER_DB_READ_URL=https://your-domain.com/api/founder-orders/slots
```

Notes:
- Set NEXT_PUBLIC_PADDLE_PW_CUSTOMER to the signed-in user's Paddle customer ID (ctm_...) or email to enable Retain.
- Keep environment mode and keys aligned. Do not mix test and live credentials.
- Do not commit real keys.
- If you target a raw server IP instead of a domain, prefer `http://<ip>/...` unless TLS is explicitly configured for that IP (SNI/certificate mismatch can cause `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR`).

## 3) Local webhook testing

Paddle must reach your webhook over the public internet.

1. Run app locally:

```bash
npm run dev
```

2. Expose localhost using your preferred tunnel.
3. In Paddle notifications, point the destination URL to:

```text
https://your-tunnel-domain/api/webhook
```

4. Trigger a test purchase from:

```text
/store/checkout/founders-combo
```

## 4) Production checklist

1. Confirm NEXT_PUBLIC_PADDLE_ENVIRONMENT=production.
2. Set live client token and live API key.
3. Set live webhook signing secret.
4. Confirm all live pri_ IDs in [lib/products.ts](lib/products.ts).
5. Confirm Paddle notification destination points to your production domain.

## 5) Validation checklist

1. Checkout opens from a product page and completes successfully.
2. /api/webhook returns 2xx for valid Paddle notifications.
3. Founder confirmation email is sent via Resend.
4. Founder slot counts load in store UI (if ORDER_DB_READ_URL is configured).
5. If ORDER_DB_URL is configured, verify persistence in droplet DB.
6. Planet checkout redirects to `/claim/{transaction_id}` when Paddle emits `checkout.completed`.
7. Planet fulfillment emails a 24-hour recovery link in the form `/claim/{transactionId}?recovery={token}`.
8. The browser exchanges the recovery token once through `/api/claim/recovery`; the claim bearer token stays in memory and is removed after the 30-minute session expires.
9. Claim status returns all planets in a multi-quantity order, and each available passport and keyfile is downloaded with `Authorization: Bearer <claim-token>`.

## Browser downloads after planet checkout

Set server-only `PADDLE_API_KEY` with transaction read access and `DISPENSER_ADMIN_TOKEN`.
The dispenser must support `POST /v1/claims/token`. Verify this in sandbox before rollout.
Checkout sends a SHA-256 digest to Paddle and passes the random proof through tab session
storage to the claim page. The page removes it immediately. Within one hour of transaction
creation, `/api/claim/checkout` verifies the proof, planet price and payment against Paddle
before requesting a 30-minute claim session. Test that opening the bare claim URL in
another browser requires the email link, and that the email link still works after checkout.

## Claim routing and CORS

The Next.js app proxies recovery, status, and download requests through same-origin `/api/claim/*`
routes. This avoids exposing the dispenser to browser CORS requirements and prevents claim tokens
from appearing in download URLs. Set `PLANETS_API_URL` on the server to the dispenser base URL.

If the browser will call `api.orraah.com` directly instead of using the proxies, the dispenser must
allow the production Orraah origin and the `Authorization` and `Content-Type` request headers.

## 6) Common issues

- Error: Missing required environment variable NEXT_PUBLIC_PADDLE_ENVIRONMENT
  - Set NEXT_PUBLIC_PADDLE_ENVIRONMENT to production.

- Error: Checkout fails to initialize in production
  - Verify NEXT_PUBLIC_PADDLE_CLIENT_TOKEN is a live token from the same Paddle account as your live pri_ IDs.

- Checkout price preview fails
  - Verify pri_ ID exists in the same live Paddle account as your token.

- Webhook signature invalid
  - Confirm PADDLE_WEBHOOK_SECRET exactly matches the notification destination secret.

- Founder slots not loading
  - Verify ORDER_DB_TOKEN and ORDER_DB_READ_URL, and check droplet endpoint health.