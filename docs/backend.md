# NEXUS backend — local-only demo

## Run and resources

Run from `C:/Users/pc/Documents/nexus-store` with the existing root dependencies:

```bash
node server/bootstrap.mjs
node --test --test-concurrency=1 tests/backend.test.mjs
node server/index.mjs
```

The runtime binds **127.0.0.1:4310**, never a public interface. It automatically performs idempotent bootstrap, then starts the outbox dispatcher and SQS consumer. The frontend development server can proxy `/api` to that address. Built frontend files are served only from root `dist/`; API misses never fall through to the SPA. No long-running server was left running by backend verification.

All AWS SDK clients explicitly use `http://127.0.0.1:4566`, `us-east-1`, and dummy `test/test`. No real AWS credentials or default credential providers are used. Context endpoints reject non-loopback URLs, URL credentials, paths, queries and fragments. Explicit SDK endpoints take precedence over AWS endpoint environment variables; integration coverage sets hostile endpoint environment variables and still verifies the local resources. SQS disables QueueUrl-based endpoint selection and rewrites generated queue URLs onto the configured loopback origin using only a validated account/queue pathname.

Default development resources, bootstrapped and retained:

- DynamoDB `nexus-dev-store`, hash key `pk`; sparse `outbox` GSI on `kind` + `pk`.
- S3 `nexus-dev-assets`, ten original generated SVG illustrations.
- SQS `nexus-dev-orders`, 15-second visibility timeout and four-day message retention.

`server/catalog.mjs` contains ten clearly fictional demo products and original vector artwork. Brands are NEXUS, PULSE and ORBIT. Categories are exactly Componentes, Periféricos, Monitores and Laptops. Prices are integer DOP centavos, not live prices or hardware claims. No external image hosts, payment processors or card fields are used.

Bootstrap conditionally inserts only missing products and never resets existing stock, orders, idempotency records or outbox entries. It reuploads the original SVGs. `NEXUS_PREFIX` is accepted by the bootstrap CLI for isolated resource verification; runtime programmatic callers pass `createContext({prefix})` explicitly. Prefixes are restricted to `nexus-dev-...` and `nexus-test-...`.

## HTTP contract

All request/response bodies below are JSON except streamed SVGs. Error bodies contain `{error: string}`; failed health additionally contains `ok:false`. Raw AWS errors, request contents, customer data and tracking tokens are not logged or returned as errors.

| Endpoint | Success | Failure |
|---|---|---|
| `GET /api/health` | 200 `{ok:true,mode:'localstack',services:{dynamodb:'ok',s3:'ok',sqs:'ok'}}` after actual DescribeTable, HeadBucket and GetQueueAttributes requests | 503 if any dependency check fails |
| `GET /api/products` | 200 `{products:[...]}` from consistent DynamoDB BatchGet; public fields `id,name,brand,category,description,price,stock,image,badge?,specs` | 503 dependency/incomplete-read failure |
| `GET /api/images/:key` | Original S3 SVG stream, `image/svg+xml; charset=utf-8`, nosniff and restrictive SVG CSP | 404 unknown/missing key; 503 S3 failure |
| `POST /api/orders` | 201 `{order}`; repeated identical idempotency key returns the same order | 400 validation/body bounds, 404 unknown product, 409 stock conflict/idempotency mismatch, 503 dependency failure |
| `GET /api/orders/:id?token=<trackingToken>` | 200 `{order}` | 404 for missing/invalid token or missing order; 503 DB failure |

Checkout payload (dummy data only):

```json
{
  "customer": {
    "name": "Cliente Demo",
    "email": "demo@example.test",
    "address": "Calle de Prueba 12",
    "city": "Ciudad Demo"
  },
  "items": [{"productId": "mouse-drift", "quantity": 1}],
  "idempotencyKey": "<client-generated UUID>"
}
```

An order has `id,status,items:[{productId,name,quantity,unitPrice}],total,currency:'DOP',createdAt,customer,trackingToken` and, after confirmation, `confirmedAt`. Initial status is `received`; the worker advances it directly to `confirmed`. No payment success is claimed. The 256-bit random tracking token is a capability: preserve it privately and pass it on every readback. Token-gated order endpoints use `Cache-Control:no-store` and `Referrer-Policy:no-referrer`. Unauthorized lookups return no order or customer data and do not disclose order existence.

Limits: 24 KiB JSON body; 1–20 input cart lines; integer quantity 1–20 per line and at most 20 after duplicate aggregation per product; names/cities 2–100 characters; address 2–500; email at most 254 and validated; UUID idempotency key. Unknown object fields, including supplied prices, are rejected. Customer text is trimmed; markup/control characters are rejected. Frontend rendering must still use escaped text nodes, not innerHTML. The backend never interpolates customer text into HTML or SVG.

## Atomic order and queue guarantees

Duplicate product IDs are aggregated, normalized lines sorted, and a canonical customer/items fingerprint computed. Product names/prices come from DynamoDB, not the client. Total and stock arithmetic use integer quantities and integer seeded centavo prices.

One DynamoDB `TransactWrite` performs conditional stock checks/decrements (`stock >= quantity` and unchanged unit price), creates the order, reserves the idempotency key with its fingerprint, and creates a PII-free durable outbox entry. A failed item condition rolls back the entire cart. Consistent idempotency reads before and after a transaction handle concurrent reuse and ambiguous results without decrementing stock twice. A changed normalized payload conflicts with 409.

HTTP checkout does **not** wait for SQS. A committed order remains valid if SQS is unavailable because its outbox entry is in the same transaction. The dispatcher queries only the sparse outbox GSI (25 entries per batch), not all orders or customer PII. It sends `{type:'order.received',orderId}` to SQS, then marks `sentAt` and removes `kind` from the index. Crashes between send and mark can produce duplicates; the consumer conditionally advances only `received` orders and accepts an already-confirmed order idempotently. It deletes the SQS message only after the DB update or a consistent confirmed read succeeds. Failed DB calls leave messages unacknowledged for visibility-timeout retry. The worker retries dependency errors; its exposed lastError is sanitized. Invalid unrelated queue messages are left unacknowledged rather than being silently discarded.

Durability here is the DynamoDB outbox/LocalStack resource model. Persistence across destruction of the LocalStack container depends on the separately configured emulator storage; this code does not promise storage outside that environment.

## Programmatic test/runtime hooks

- `server/app.mjs`: `createContext({prefix,endpoint})`, `bootstrap(ctx)`, `createApp(ctx,{distDir})`, `cleanup(ctx)`, `closeContext(ctx)`, and reexports `startWorker`, `dispatchOnce`, `consumeOnce`.
- `startWorker(ctx,{intervalMs})` returns `{close: async function,lastError}`. Close stops the timer and awaits in-flight work.
- `server/index.mjs`: `startServer({ctx,port,workerIntervalMs})` returns `{app,ctx,server,worker,close}`. Close is idempotent, stops worker/HTTP and releases SDK clients without deleting resources. Importing the module does not start a server. CLI SIGINT/SIGTERM invoke close.
- `cleanup(ctx)` refuses development prefixes. It deletes only the exact test context's bucket/objects, queue and table; it retains the original owned queue URL so dependency-failure tests cannot redirect cleanup accidentally.

Tests use unique `nexus-test-<UUID>` contexts, loopback ephemeral HTTP listeners, fictitious customer data and real LocalStack SDK calls. There are no mocked AWS/HTTP responses. Test hooks close workers/listeners, clean test-owned resources and release clients in finally. Static fixture files use the Hermes scratch directory and are removed afterward. Runtime/CLI resource persistence, hostile endpoint environment overrides, SQS failure recovery, no-ack-on-DB-failure and cleanup readback are covered in addition to catalog/checkout validation, token privacy, stock races and idempotency.

## Preserved RED / development failure log

These are actual observed failure excerpts, not simulated outputs. Each new feature below was exercised failing before its implementation, then rerun green. Dependency-loss and bootstrap-preservation tests were added as regression coverage for behavior already established by those vertical slices.

1. Health bootstrap first run: `tests 1`, `pass 0`, `fail 1`; `Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\Users\pc\Documents\nexus-store\server\app.mjs'`. After implementation: one passing test.
2. Catalog/S3 first run: `tests 2`, `pass 1`, `fail 1`; `SyntaxError: Unexpected token '<', "<!DOCTYPE "... is not valid JSON` because the unimplemented endpoint returned Express's HTML 404. After implementation: two passing tests.
3. Atomic checkout first run: `tests 3`, `pass 2`, `fail 1`; same JSON parse error from the missing POST route. After implementation: three passing tests.
4. Token readback first run: `tests 4`, `pass 3`, `fail 1`; `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 404 !== 200`. After implementation: four passing tests.
5. Validation first run: `tests 5`, `pass 4`, `fail 1`; `AssertionError [ERR_ASSERTION]: {}` / `503 !== 400`. After implementation: five passing tests.
6. Stock conflict first run: `tests 6`, `pass 5`, `fail 1`; `503 !== 409`. After mapping conditional transaction failures: six passing tests, including a real concurrent last-unit race.
7. Idempotency first run: `tests 7`, `pass 6`, `fail 1`; actual concurrent statuses `[409,201]` versus expected `[201,201]`. After consistent replay/conflict handling: seven passing tests.
8. Initial worker test exposed a test-harness cleanup failure: a missing dispatcher export threw synchronously after the test changed its queue URL. Cleanup then targeted a nonexistent queue and left SDK connections open. The run printed eight test results and `[Command timed out after 180s]`, exit 124. An explicit export assertion made RED deterministic: `dispatcher export must exist`, actual `'undefined'`, expected `'function'`; `tests 8`, `pass 7`, `fail 1`. After worker implementation: eight passing tests.
9. Cleanup regression reproduced the URL-identity bug: `tests 11`, `pass 10`, `fail 1`; `QueueDoesNotExist: The specified queue does not exist.` from `cleanup`. Cleanup now uses the owned queue identity and tolerates already-missing resources; fixture cleanup closes SDK clients in finally. The exact leaked test prefix `nexus-test-a78a295e-ab79-4583-885e-2eabeb0fcb05` was cleaned explicitly, and final resource listing verifies no test tables, buckets or queues remain.
10. One run also printed the SDK warning `a request has exceeded the configured 3000 ms requestTimeout`. The client now explicitly sets a 5000 ms request timeout with `throwOnRequestTimeout:true` rather than warning without failing. The final verification run emitted no warnings.
11. Static-serving first run: `tests 12`, `pass 11`, `fail 1`; `404 !== 200`. The first implementation then failed SPA navigation with actual `'{"error":"Dependencia local no disponible"}'`. The fixture directory began with a dot, and absolute `sendFile` applied dotfile handling to the full path. Using relative `index.html` plus an explicit root fixed it. After correction: twelve passing tests.
12. Endpoint confinement first run: `tests 13`, `pass 12`, `fail 1`; `AssertionError [ERR_ASSERTION]: Missing expected exception.` for a credential-bearing loopback URL. The context now rejects URL credentials and queue URLs are normalized. After implementation: thirteen passing tests.
13. Runtime lifecycle first run: `tests 14`, `pass 13`, `fail 1`; `Error [ERR_MODULE_NOT_FOUND]` for `server/index.mjs`. After implementation: fourteen passing tests.
14. Bootstrap CLI first run: `tests 15`, `pass 14`, `fail 1`; `Error: Cannot find module 'C:\Users\pc\Documents\nexus-store\server\bootstrap.mjs'`, child exit `1 !== 0`. After implementation: fifteen passing tests. Additional real connection-failure acknowledgment regression brings final coverage to sixteen passing tests.

## Final real integration execution

Command: `node --test --test-concurrency=1 tests/backend.test.mjs`

Exit code: **0**. Exact captured output:

```text
✔ checkout atomically aggregates duplicates, calculates integer total and creates durable outbox (1680.9017ms)
✔ order readback requires an unguessable tracking token and never leaks PII (712.4103ms)
✔ invalid and oversized checkout input is rejected without trusting client prices (822.4094ms)
✔ insufficient stock rolls back the entire cart and concurrent last-unit checkout has one winner (790.9239ms)
✔ idempotency returns one order for sequential and concurrent reuse and conflicts on changed payload (713.8531ms)
✔ durable outbox survives SQS failure then dispatcher and idempotent consumer confirm the order (922.9088ms)
✔ real DynamoDB loss returns sanitized 503 instead of fake health, catalog or checkout success (625.1922ms)
✔ bootstrap reruns preserve stock, orders and idempotency (997.4264ms)
✔ test cleanup uses owned resource identity even when a dependency URL is changed (570.984ms)
✔ production serves only dist assets and SPA navigation, never API fallthrough or server source (583.6174ms)
✔ AWS clients and generated queue URLs stay loopback despite endpoint environment overrides (566.9264ms)
✔ runtime starts only on loopback and close hook stops HTTP and worker without deleting data (929.7098ms)
✔ bootstrap CLI verifies isolated resources with readback and preserves existing inventory (1955.1655ms)
✔ consumer does not acknowledge SQS messages when its real DynamoDB connection fails (3896.6734ms)
✔ catalog uses seeded DynamoDB products and original S3 SVGs (751.4989ms)
✔ health verifies all three real LocalStack resources (519.7498ms)
ℹ tests 16
ℹ suites 0
ℹ pass 16
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 17204.6085
```

## Actual development bootstrap readback

Command: `node server/bootstrap.mjs` (also executed twice consecutively to verify rerun behavior). Exit code **0**. Latest exact captured output:

```json
{
  "ok": true,
  "mode": "localstack",
  "table": "nexus-dev-store",
  "bucket": "nexus-dev-assets",
  "queueUrl": "http://127.0.0.1:4566/000000000000/nexus-dev-orders",
  "products": 10,
  "images": 10,
  "services": {
    "dynamodb": "ok",
    "s3": "ok",
    "sqs": "ok"
  }
}
```

Independent SDK readback after the final test/cleanup run (list operations are read-only; only development resources remain):

```json
{
  "tables": [
    "nexus-dev-store"
  ],
  "buckets": [
    "nexus-dev-assets"
  ],
  "testQueues": [],
  "devTableStatus": "ACTIVE",
  "outboxIndex": [
    {
      "name": "outbox",
      "status": "ACTIVE"
    }
  ],
  "devImages": 10,
  "devQueue": {
    "ApproximateNumberOfMessages": "0",
    "ApproximateNumberOfMessagesNotVisible": "0"
  },
  "inventory": [
    {
      "id": "cpu-nova",
      "stock": 14
    },
    {
      "id": "gpu-aurora",
      "stock": 8
    },
    {
      "id": "headset-echo",
      "stock": 12
    },
    {
      "id": "keyboard-wave",
      "stock": 20
    },
    {
      "id": "laptop-roam",
      "stock": 7
    },
    {
      "id": "laptop-vertex",
      "stock": 6
    },
    {
      "id": "monitor-arc",
      "stock": 11
    },
    {
      "id": "monitor-horizon",
      "stock": 9
    },
    {
      "id": "mouse-drift",
      "stock": 25
    },
    {
      "id": "ram-flux",
      "stock": 18
    }
  ]
}
```

## Remaining scope / blockers

No backend blocker remains. Development resources are intentionally retained and the standalone runtime was not left listening. Frontend rendering/accessibility/end-to-end browser checks, root dependency scripts and the parent dev launcher belong to the frontend/parent work and were not edited here. No root package files or `tests/frontend.test.mjs` were modified.
