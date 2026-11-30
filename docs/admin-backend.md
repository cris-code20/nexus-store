# Local admin backend

## Scope and first visit

This is a local-only demonstration against LocalStack at `http://127.0.0.1:4566`, using explicit dummy `test` credentials and `us-east-1`. It is **not production IAM**, a hosted identity provider, or an internet-safe deployment. The API must remain bound to loopback. Do not expose LocalStack or the API to a network or reverse proxy.

Open `/admin` through the local store or the Vite development origin `http://127.0.0.1:5180`. On the first visit the user chooses their own name, email, and password. There is no default password and bootstrap does not create an administrator. Anyone with access to the local browser/API can claim the first-run setup before it is configured; that is an intentional local trust boundary.

## Authentication contract

Every admin response, including malformed JSON errors, uses `Cache-Control: no-store`.

- `GET /api/admin/session`: `200 { admin, csrfToken, needsSetup }`. A signed-out visitor has `admin: null` and `csrfToken: null`. `needsSetup` is true only while `ADMIN#primary` is absent. An authenticated public admin is exactly `{ id: "primary", name, email }`.
- `POST /api/admin/setup`: strict `{ name, email, password }`; password length 12–128 characters, name 2–120, valid email up to 254. Email is normalized to lowercase. Returns `201` with the session shape. Conditional insertion of `ADMIN#primary` ensures only one racing first-run request wins; subsequent setup returns `409`.
- `POST /api/admin/login`: strict `{ email, password }`; successful login returns `200` with the session shape. Wrong credentials return generic `401`. Successful login creates a fresh cookie and CSRF token, invalidating the valid session presented by that browser, if any.
- `POST /api/admin/logout`: authenticated, same-origin, CSRF-protected; returns `200 { ok: true }`, deletes the exact persisted session, and clears its cookie. Reusing a logged-out cookie is unauthorized.

Passwords are asynchronously derived with Node's scrypt, a separately generated 16-byte random salt, and a 64-byte derived key. Only salt and hash are persisted, never the password. Password comparison uses `timingSafeEqual`; JSON responses and application logs never contain the password, hash, salt, or cookie token.

The random 32-byte cookie value is stored only as its SHA-256 digest in a `SESSION#<digest>` key. Records contain `adminId`, an independent random 32-byte CSRF token, and `expiresAt` in epoch seconds. Expiry is checked by the server on each use; it does not depend on DynamoDB TTL deletion. Sessions survive app restart because authentication reads DynamoDB, not an in-process session map.

Cookie: `nexus_admin`, `HttpOnly`, `SameSite=Strict`, `Path=/api/admin`, `Max-Age=28800`. `Secure` is deliberately false **only because this is local HTTP**. Never store a session token or password in browser localStorage. Keep the returned CSRF token in memory and refresh it from the session endpoint after navigation.

Login reserves attempts before asynchronous password work: at most five failures per fifteen-minute window per socket IP, then `429` with `Retry-After`. The in-memory map is bounded to 1,000 entries, expired windows are pruned, successful login resets the window, and forwarded IP headers/email changes cannot bypass the key. This throttle is intentionally process-local and resets on app restart.

## Browser request checks

All admin requests reject Host names other than literal `127.0.0.1`, `localhost`, or `[::1]` with an optional valid port. Setup, login, and all admin writes additionally require `Origin` equal to the request's local origin or exactly `http://127.0.0.1:5180` for the Vite proxy. Missing, `null`, external, or different-port origins are rejected, as is `Sec-Fetch-Site: cross-site`.

Authenticated writes additionally require `X-CSRF-Token` matching the persisted token using a fixed-length timing-safe comparison. Statuses: invalid input `400`, missing/expired authentication `401`, rejected origin or CSRF `403`, duplicates/stale stock `409`, throttled login `429`, unavailable dependency `503`.

`registerAdminRoutes(app, ctx)` returns `{ requireAdmin, requireWrite }`. Both are async Express middleware forwarding errors to `next`; `requireAdmin` populates `req.adminSession`. Discount routes use the same middleware, registered before the `/api` fallback.

## Products and prices

- `GET /api/products`: public `{ products }`.
- `GET /api/admin/products`: same shape, authenticated.
- `POST /api/admin/products`: authenticated and CSRF-protected; `201 { product }`.
- `PATCH /api/admin/products/:id`: authenticated and CSRF-protected; `200 { product }`.

Create input is strict and contains only:

| Field | Rule |
| --- | --- |
| `id` | Immutable slug, `[a-z0-9-]{1,60}` |
| `name` | 2–120 characters |
| `brand` | 2–60 characters |
| `category` | `Componentes`, `Periféricos`, `Monitores`, or `Laptops` |
| `description` | 2–1,000 characters |
| `price` | Safe integer DOP centavos, 1–100,000,000 |
| `stock` | Integer, 0–100,000 |
| `specs` | 1–8 strings, each 1–120 characters |

Text fields are trimmed. Unknown keys, floating-point prices, negatives, external image URLs, arbitrary SVG uploads, and client-selected shape/color are rejected. The server sets `image` to `/api/images/<id>.svg`, selecting only trusted original category artwork and a fixed palette. No product text is interpolated into SVG markup. Duplicate IDs return `409` without replacing the original record or image.

PATCH accepts only a nonempty subset of `name`, `brand`, `category`, `description`, `price`, `stock`, and `specs`, plus the stock concurrency guard `expectedStock`. Any stock write requires that guard; missing or stale expected stock returns `409`. `expectedStock` without a stock write is invalid. DynamoDB conditionally updates only supplied attributes, so a price/name change cannot overwrite a concurrent sale's stock or unrelated metadata. Reload the product after `409` before retrying; never blindly resend an absolute stock count. Category changes keep the original illustration asset.

`listProducts(ctx)` scans every DynamoDB page with `begins_with(pk, 'PRODUCT#')`, consistently reads records, and whitelists public fields (`id`, `name`, `brand`, `category`, `description`, `price`, `stock`, `specs`, `image`, optional `badge`). Seed products retain their original order; custom IDs follow alphabetically. Admin/session/order/internal metadata is never included. Bootstrap keeps put-if-absent semantics, preserving prices, stock, and custom records.

Image reads validate the slug/SVG key, require the corresponding `PRODUCT#<id>` record, then stream that exact S3 key with SVG content type, `nosniff`, and restrictive CSP. Traversal, arbitrary object keys, and absent products return `404`.

DynamoDB and S3 are separate stores: a dependency failure returns `503`, not fabricated success. New product records remain staged with an internal `imagePending` marker until their generated S3 asset has been uploaded. Staged products are excluded from public/admin catalog listings, image reads and checkout. Repeating the identical creation payload resumes an incomplete upload; a conflicting payload keeps duplicate protection. Publication removes the marker only after S3 succeeds. This is a recoverable publication protocol, not a cross-service transaction. There is no deletion API. A real missing-bucket regression verifies that a failed creation cannot be purchased and that an identical retry publishes it successfully.

## Verification

Run `node --test tests/admin.test.mjs` for the isolated admin/backend integration suite, or `npm test` for all suites. Tests use unique `nexus-test-admin-<uuid>` resource prefixes, generated test-only passwords that are never printed, real DynamoDB/S3/SQS, and explicit cleanup with absence checks. They do not configure a development administrator or stop the existing server.

Coverage includes setup races and validation, password hashing, durable restart sessions, rotation/logout/expiry, origin/Host/CSRF rejection, throttling, catalog pagination beyond 1 MiB, public-field filtering, all four original image types, duplicate protection, dynamic image streaming, authoritative checkout prices, stale-stock conflicts and concurrent updates, bootstrap preservation, and shared discount security.

The emulator's persistence snapshots intermittently logged snapshot-save timeouts while exercising this work. Tests allow a bounded 30-second request timeout only on their owned clients; the production five-second timeout and loopback endpoint hardening remain unchanged. Do not restart/reset the emulator or delete development resources to hide this infrastructure condition.
