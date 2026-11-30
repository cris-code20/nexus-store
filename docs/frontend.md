# NEXUS frontend

## Scope

React + Vite single-page demo storefront, entirely Spanish. System Arial/Helvetica sans and Cascadia/Consolas labels work offline. Original graphite/lime visual system; no remote fonts, stock photography, account controls, or payment fields.

- `web/App.jsx`: real API catalog, live health pill, search/category/sort, product detail, cart drawer, shipping checkout, order tracking.
- `web/Dialog.jsx`: one native modal dialog, no nested dialogs; initial heading focus, native focus trap, Escape/backdrop close, trigger focus restoration.
- `web/store.mjs`: pure inventory/cart/search/money/checkout/idempotency behavior.
- `web/api.mjs`: bounded JSON fetches, non-2xx errors, catalog/order response validation.
- `web/styles.css`: responsive design tokens, 4-column desktop / 2-column tablet and mobile / 1-column below 360px; reduced-motion and keyboard-focus support.
- `web/verify-ui.mjs`: bounded Playwright smoke check; starts a temporary Vite instance on 5191 and always closes it. It never starts the backend or injects fictional API fallback data.

## API

Vite proxies `/api` to `http://127.0.0.1:4310`. Product data and SVG URLs come only from `GET /api/products`; health only from `GET /api/health`. No hardcoded product fallback. Failed/malformed API responses show retryable errors, never fabricated success.

Orders use `POST /api/orders`, with integer quantities and customer shipping fields. DOP prices remain integer centavos until formatted through `Intl.NumberFormat('es-DO', { currency: 'DOP' })`. A received order is not a payment; the UI explicitly says no charges or shipments occur. Tracking uses the backend order ID and opaque token and polls at most eight times before allowing manual refresh.

## Local persistence

- `nexus.cart.v1`: product IDs and quantities; reconciled against API inventory, with invalid, negative, fractional, unknown, sold-out and duplicate entries sanitized.
- `nexus.checkout.v1`: canonical payload fingerprint and UUID v4 idempotency key, written before network submission. Identical retries reuse the key. Changing customer/cart invalidates it. An unfinished checkout restores its shipping draft on reload. The fingerprint contains the demo shipping data; use fictional inputs.
- `nexus.order.v1`: last order ID and tracking token, used to re-fetch the real order on demand.

Storage is guarded against parsing/quota/access errors. If persistence fails, the page retains in-memory state and warns not to close the tab. A synchronous submission lock plus disabled controls prevents double submits.

## Verification

```bash
node --test tests/frontend.test.mjs
npm run build
node web/verify-ui.mjs
```

Eight `node:test` business tests were introduced in vertical RED → GREEN cycles: corrupted cart restoration, stock clamping/total, accent-insensitive catalog selection, customer validation, UUID retry identity, API failure handling, product contract validation, and order status validation.

Initial actual execution: all 8 tests passed; production Vite build succeeded; Playwright Chromium verified 1440px and 390px layouts without horizontal overflow, empty-cart drawer, Escape, restored focus, focus containment, and no browser page errors. The backend was not yet listening on 4310, so this smoke run verified the truthful API-unavailable state, not a fabricated catalog or accepted order.

Smoke screenshots are written to `C:/Users/pc/AppData/Local/hermes/cache/scratch/nexus-frontend-check/` (`desktop.png`, `mobile.png`, `mobile-cart.png`). Re-run after the parent starts the real API to inspect actual SVG product composition and complete the live checkout/confirmation flow.
