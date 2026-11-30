import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

async function fixture(t, appOptions) {
  const backend = await import('../server/app.mjs');
  const ctx = backend.createContext({ prefix: `nexus-test-${randomUUID()}` });
  let server;
  const workers = [];
  t.after(async () => {
    try {
      await Promise.all(workers.map(worker => worker.close()));
      if (server) await new Promise(resolve => server.close(resolve));
      await backend.cleanup(ctx);
    } finally { backend.closeContext(ctx); }
  });
  await backend.bootstrap(ctx);
  const app = backend.createApp(ctx, appOptions);
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ...backend, startWorker: (...args) => { const worker = backend.startWorker(...args); workers.push(worker); return worker; }, ctx, base, request: async (path, options) => {
    const res = await fetch(base + path, options);
    return { status: res.status, body: await res.json() };
  }};
}

const customer = { name: 'Cliente Demo', email: 'demo@example.test', address: 'Calle de Prueba 12', city: 'Ciudad Demo' };
const payload = (items = [{ productId: 'mouse-drift', quantity: 1 }]) => ({ customer, items, idempotencyKey: randomUUID() });
const post = (f, body) => f.request('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('checkout atomically aggregates duplicates, calculates integer total and creates durable outbox', async t => {
  const f = await fixture(t);
  const before = (await f.request('/api/products')).body.products.find(p => p.id === 'mouse-drift');
  const result = await post(f, payload([{ productId: before.id, quantity: 1 }, { productId: before.id, quantity: 2 }]));
  assert.equal(result.status, 201);
  const o = result.body.order;
  assert.equal(o.status, 'received');
  assert.equal(o.currency, 'DOP');
  assert.equal(o.total, before.price * 3);
  assert.equal(o.items.length, 1);
  assert.equal(o.items[0].quantity, 3);
  assert.equal(o.items[0].unitPrice, before.price);
  assert.ok(Number.isSafeInteger(o.total));
  assert.match(o.trackingToken, /^[a-f0-9]{64}$/);
  const after = (await f.request('/api/products')).body.products.find(p => p.id === before.id);
  assert.equal(after.stock, before.stock - 3);
  const { GetCommand } = await import('@aws-sdk/lib-dynamodb');
  const pending = await f.ctx.db.send(new GetCommand({ TableName: f.ctx.table, Key: { pk: `OUTBOX#${o.id}` }, ConsistentRead: true }));
  assert.equal(pending.Item.orderId, o.id);
  assert.equal(pending.Item.kind, 'OUTBOX');
  assert.equal(pending.Item.customer, undefined);
});

test('order readback requires an unguessable tracking token and never leaks PII', async t => {
  const f = await fixture(t);
  const { body: { order } } = await post(f, payload());
  const valid = await f.request(`/api/orders/${order.id}?token=${order.trackingToken}`);
  assert.equal(valid.status, 200);
  assert.deepEqual(valid.body.order, order);
  for (const suffix of ['', '?token=bad', `?token=${'a'.repeat(64)}`]) {
    const denied = await f.request(`/api/orders/${order.id}${suffix}`);
    assert.equal(denied.status, 404);
    assert.equal(JSON.stringify(denied.body).includes(customer.email), false);
    assert.equal(denied.body.order, undefined);
  }
  assert.equal((await f.request(`/api/orders/${randomUUID()}?token=${order.trackingToken}`)).status, 404);
});

test('invalid and oversized checkout input is rejected without trusting client prices', async t => {
  const f = await fixture(t);
  const bad = [
    {}, { ...payload(), items: [] }, { ...payload(), items: Array.from({ length: 21 }, () => ({ productId: 'mouse-drift', quantity: 1 })) },
    ...[0, -1, 1.5, '1', 21, null].map(quantity => payload([{ productId: 'mouse-drift', quantity }])),
    payload([{ productId: 'mouse-drift', quantity: 11 }, { productId: 'mouse-drift', quantity: 10 }]),
    { ...payload(), idempotencyKey: 'not-a-uuid' },
    { ...payload(), customer: { ...customer, email: 'not-mail' } },
    { ...payload(), customer: { ...customer, name: '<script>alert(1)</script>' } },
    { ...payload(), customer: { ...customer, address: 'x'.repeat(501) } },
    { ...payload(), price: 1 }, payload([{ productId: 'mouse-drift', quantity: 1, unitPrice: 1 }]),
  ];
  for (const body of bad) { const res = await post(f, body); assert.equal(res.status, 400, JSON.stringify(body)); assert.equal(typeof res.body.error, 'string'); }
  const malformed = await f.request('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
  assert.equal(malformed.status, 400);
  assert.equal((await post(f, { ...payload(), extra: 'x'.repeat(25000) })).status, 400);
  assert.equal((await post(f, payload([{ productId: 'unknown-product', quantity: 1 }]))).status, 404);
});

test('insufficient stock rolls back the entire cart and concurrent last-unit checkout has one winner', async t => {
  const f = await fixture(t);
  const { UpdateCommand } = await import('@aws-sdk/lib-dynamodb');
  await f.ctx.db.send(new UpdateCommand({ TableName: f.ctx.table, Key: { pk: 'PRODUCT#mouse-drift' }, UpdateExpression: 'SET stock = :one', ExpressionAttributeValues: { ':one': 1 } }));
  const impossible = await post(f, payload([{ productId: 'keyboard-wave', quantity: 1 }, { productId: 'mouse-drift', quantity: 2 }]));
  assert.equal(impossible.status, 409);
  const products = (await f.request('/api/products')).body.products;
  assert.equal(products.find(p => p.id === 'keyboard-wave').stock, 20);
  assert.equal(products.find(p => p.id === 'mouse-drift').stock, 1);
  const raced = await Promise.all([post(f, payload()), post(f, payload())]);
  assert.deepEqual(raced.map(r => r.status).sort(), [201, 409]);
  const after = (await f.request('/api/products')).body.products.find(p => p.id === 'mouse-drift');
  assert.equal(after.stock, 0);
});

test('idempotency returns one order for sequential and concurrent reuse and conflicts on changed payload', async t => {
  const f = await fixture(t);
  const body = payload([{ productId: 'mouse-drift', quantity: 1 }, { productId: 'mouse-drift', quantity: 1 }]);
  const raced = await Promise.all([post(f, body), post(f, body)]);
  assert.deepEqual(raced.map(r => r.status), [201, 201]);
  assert.deepEqual(raced[0].body.order, raced[1].body.order);
  const replay = await post(f, { ...body, items: [{ productId: 'mouse-drift', quantity: 2 }] });
  assert.equal(replay.status, 201);
  assert.deepEqual(replay.body.order, raced[0].body.order);
  assert.equal((await post(f, { ...body, items: [{ productId: 'mouse-drift', quantity: 3 }] })).status, 409);
  assert.equal((await post(f, { ...body, customer: { ...customer, city: 'Otra Ciudad Demo' } })).status, 409);
  assert.equal((await f.request('/api/products')).body.products.find(p => p.id === 'mouse-drift').stock, 23);
});

test('durable outbox survives SQS failure then dispatcher and idempotent consumer confirm the order', async t => {
  const f = await fixture(t);
  const { GetCommand } = await import('@aws-sdk/lib-dynamodb');
  const { SendMessageCommand, GetQueueAttributesCommand } = await import('@aws-sdk/client-sqs');
  assert.equal(typeof f.dispatchOnce, 'function', 'dispatcher export must exist');
  const queueUrl = f.ctx.queueUrl;
  t.after(() => { f.ctx.queueUrl = queueUrl; });
  f.ctx.queueUrl = queueUrl.replace(f.ctx.queueName, `${f.ctx.queueName}-missing`);
  const placed = await post(f, payload());
  assert.equal(placed.status, 201, 'HTTP checkout must not await SQS');
  const order = placed.body.order;
  await assert.rejects(() => f.dispatchOnce(f.ctx));
  const pending = await f.ctx.db.send(new GetCommand({ TableName: f.ctx.table, Key: { pk: `OUTBOX#${order.id}` }, ConsistentRead: true }));
  assert.equal(pending.Item.kind, 'OUTBOX');
  f.ctx.queueUrl = queueUrl;
  const worker = f.startWorker(f.ctx, { intervalMs: 30 });
  t.after(() => worker.close());
  let read;
  for (let i = 0; i < 100; i++) {
    read = await f.request(`/api/orders/${order.id}?token=${order.trackingToken}`);
    if (read.body.order.status === 'confirmed') break;
    await new Promise(r => setTimeout(r, 30));
  }
  assert.equal(read.body.order.status, 'confirmed');
  await worker.close();
  const confirmedAt = read.body.order.confirmedAt;
  assert.ok(confirmedAt);
  await f.ctx.sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: JSON.stringify({ type: 'order.received', orderId: order.id }) }));
  await f.consumeOnce(f.ctx);
  const replayed = await f.request(`/api/orders/${order.id}?token=${order.trackingToken}`);
  assert.equal(replayed.body.order.confirmedAt, confirmedAt);
  const sent = await f.ctx.db.send(new GetCommand({ TableName: f.ctx.table, Key: { pk: `OUTBOX#${order.id}` }, ConsistentRead: true }));
  assert.ok(sent.Item.sentAt);
  assert.equal(sent.Item.kind, undefined);
  const queue = await f.ctx.sqs.send(new GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'] }));
  assert.equal(queue.Attributes.ApproximateNumberOfMessages, '0');
  assert.equal(queue.Attributes.ApproximateNumberOfMessagesNotVisible, '0');
});

test('real DynamoDB loss returns sanitized 503 instead of fake health, catalog or checkout success', async t => {
  const f = await fixture(t);
  const { DeleteTableCommand } = await import('@aws-sdk/client-dynamodb');
  await f.ctx.ddb.send(new DeleteTableCommand({ TableName: f.ctx.table }));
  for (const res of [await f.request('/api/health'), await f.request('/api/products'), await post(f, payload())]) {
    assert.equal(res.status, 503);
    assert.equal(typeof res.body.error, 'string');
    assert.equal(JSON.stringify(res.body).includes('ResourceNotFoundException'), false);
    assert.equal(res.body.ok === true, false);
  }
});

test('bootstrap reruns preserve stock, orders and idempotency', async t => {
  const f = await fixture(t);
  const body = payload();
  const order = (await post(f, body)).body.order;
  await f.bootstrap(f.ctx);
  assert.equal((await f.request('/api/products')).body.products.find(p => p.id === 'mouse-drift').stock, 24);
  assert.deepEqual((await f.request(`/api/orders/${order.id}?token=${order.trackingToken}`)).body.order, order);
  assert.deepEqual((await post(f, body)).body.order, order);
});

test('test cleanup uses owned resource identity even when a dependency URL is changed', async t => {
  const f = await fixture(t);
  const actual = f.ctx.queueUrl;
  f.ctx.queueUrl += '-missing';
  try { await f.cleanup(f.ctx); } finally { f.ctx.queueUrl = actual; }
  const { GetQueueAttributesCommand } = await import('@aws-sdk/client-sqs');
  const { DescribeTableCommand } = await import('@aws-sdk/client-dynamodb');
  const { HeadBucketCommand } = await import('@aws-sdk/client-s3');
  await assert.rejects(() => f.ctx.sqs.send(new GetQueueAttributesCommand({ QueueUrl: actual, AttributeNames: ['QueueArn'] })));
  await assert.rejects(() => f.ctx.ddb.send(new DescribeTableCommand({ TableName: f.ctx.table })));
  await assert.rejects(() => f.ctx.s3.send(new HeadBucketCommand({ Bucket: f.ctx.bucket })));
});

test('production serves only dist assets and SPA navigation, never API fallthrough or server source', async t => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { resolve } = await import('node:path');
  const distDir = await mkdtemp(resolve(process.env.TMPDIR || 'C:/Users/pc/AppData/Local/hermes/cache/scratch', 'nexus-static-test-'));
  t.after(() => rm(distDir, { recursive: true, force: true }));
  await writeFile(resolve(distDir, 'index.html'), '<!doctype html><h1>NEXUS static fixture</h1>');
  await writeFile(resolve(distDir, 'demo.js'), 'console.log("static fixture");');
  const f = await fixture(t, { distDir });
  const page = await fetch(f.base + '/', { headers: { accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /NEXUS static fixture/);
  const navigation = await fetch(f.base + '/catalogo', { headers: { accept: 'text/html' } });
  assert.match(await navigation.text(), /NEXUS static fixture/);
  assert.equal((await fetch(f.base + '/demo.js')).status, 200);
  assert.equal((await f.request('/api/not-a-route')).status, 404);
  assert.equal((await fetch(f.base + '/.env')).status, 404);
  const source = await fetch(f.base + '/server/app.mjs');
  assert.equal(source.status, 404);
  assert.equal((await source.text()).includes('DynamoDBClient'), false);
});

test('AWS clients and generated queue URLs stay loopback despite endpoint environment overrides', async t => {
  const backend = await import('../server/app.mjs');
  for (const endpoint of ['https://dynamodb.us-east-1.amazonaws.com', 'http://evil.test:4566', 'http://127.0.0.1:4566@evil.test', 'http://user:pass@127.0.0.1:4566']) {
    assert.throws(() => backend.createContext({ endpoint }));
  }
  const keys = ['AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_DYNAMODB', 'AWS_ENDPOINT_URL_S3', 'AWS_ENDPOINT_URL_SQS'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  for (const key of keys) process.env[key] = 'https://must-not-contact.example.test';
  t.after(() => { for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });
  const f = await fixture(t);
  assert.equal(new URL(f.ctx.queueUrl).hostname, '127.0.0.1');
  assert.equal((await f.request('/api/health')).status, 200);
  const dev = backend.createContext();
  try { await assert.rejects(() => f.cleanup(dev), /test-owned/); } finally { backend.closeContext(dev); }
});

test('runtime starts only on loopback and close hook stops HTTP and worker without deleting data', async t => {
  const f = await fixture(t);
  const runtime = await import('../server/index.mjs');
  const running = await runtime.startServer({ ctx: f.createContext({ prefix: f.ctx.prefix }), port: 0, workerIntervalMs: 30 });
  t.after(() => running.close());
  assert.equal(running.server.address().address, '127.0.0.1');
  const health = await fetch(`http://127.0.0.1:${running.server.address().port}/api/health`);
  assert.equal(health.status, 200);
  await running.close();
  assert.equal(running.server.listening, false);
  const { DescribeTableCommand } = await import('@aws-sdk/client-dynamodb');
  const verifier = f.createContext({ prefix: f.ctx.prefix });
  try { assert.equal((await verifier.ddb.send(new DescribeTableCommand({ TableName: verifier.table }))).Table.TableStatus, 'ACTIVE'); }
  finally { f.closeContext(verifier); }
});

test('bootstrap CLI verifies isolated resources with readback and preserves existing inventory', async t => {
  const f = await fixture(t);
  await post(f, payload());
  const { spawnSync } = await import('node:child_process');
  const child = spawnSync(process.execPath, ['server/bootstrap.mjs'], { cwd: process.cwd(), env: { ...process.env, NEXUS_PREFIX: f.ctx.prefix }, encoding: 'utf8', timeout: 30000 });
  assert.equal(child.status, 0, child.stderr);
  const report = JSON.parse(child.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.table, f.ctx.table);
  assert.equal(report.products, 10);
  assert.equal(report.images, 10);
  assert.deepEqual(report.services, { dynamodb: 'ok', s3: 'ok', sqs: 'ok' });
  assert.equal((await f.request('/api/products')).body.products.find(p => p.id === 'mouse-drift').stock, 24);
});

test('consumer does not acknowledge SQS messages when its real DynamoDB connection fails', async t => {
  const f = await fixture(t);
  const order = (await post(f, payload())).body.order;
  await f.dispatchOnce(f.ctx);
  const unavailable = f.createContext({ prefix: f.ctx.prefix, endpoint: 'http://127.0.0.1:1' });
  const workingDb = f.ctx.db;
  try {
    f.ctx.db = unavailable.db;
    await assert.rejects(() => f.consumeOnce(f.ctx));
  } finally { f.ctx.db = workingDb; f.closeContext(unavailable); }
  const read = await f.request(`/api/orders/${order.id}?token=${order.trackingToken}`);
  assert.equal(read.body.order.status, 'received');
  const { GetQueueAttributesCommand } = await import('@aws-sdk/client-sqs');
  const queue = await f.ctx.sqs.send(new GetQueueAttributesCommand({ QueueUrl: f.ctx.queueUrl, AttributeNames: ['ApproximateNumberOfMessagesNotVisible'] }));
  assert.equal(queue.Attributes.ApproximateNumberOfMessagesNotVisible, '1', 'failed DB update must leave message available for retry after visibility timeout');
});

test('catalog uses seeded DynamoDB products and original S3 SVGs', async t => {
  const f = await fixture(t);
  const res = await f.request('/api/products');
  assert.equal(res.status, 200);
  assert.ok(res.body.products.length >= 8 && res.body.products.length <= 12);
  assert.deepEqual([...new Set(res.body.products.map(p => p.category))].sort(), ['Componentes', 'Laptops', 'Monitores', 'Periféricos']);
  for (const p of res.body.products) {
    assert.ok(Number.isSafeInteger(p.price) && p.price > 0);
    assert.ok(Number.isSafeInteger(p.stock));
    const image = await fetch(f.base + p.image);
    assert.equal(image.status, 200);
    assert.match(image.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(await image.text(), /<svg/);
  }
});

test('health verifies all three real LocalStack resources', async t => {
  const f = await fixture(t);
  const res = await f.request('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, mode: 'localstack', services: { dynamodb: 'ok', s3: 'ok', sqs: 'ok' } });
});
