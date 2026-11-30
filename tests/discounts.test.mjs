import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PutCommand, TransactWriteCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { GetQueueAttributesCommand } from '@aws-sdk/client-sqs';

import { createContext, bootstrap, cleanup, closeContext, createApp } from '../server/app.mjs';
import { getItem } from '../server/orders.mjs';
import { resolveDiscount, discountTransaction } from '../server/discounts.mjs';

async function fixture(t) {
  const ctx = createContext({ prefix: `nexus-test-discounts-${randomUUID()}` });
  // Parallel agent suites share LocalStack; retain real clients but allow slow emulator writes.
  for (const client of [ctx.ddb, ctx.s3, ctx.sqs]) client.config.requestHandler.updateHttpClientConfig('requestTimeout', 20000);
  let server;
  t.after(async () => {
    try {
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      await cleanup(ctx);
      await assert.rejects(() => ctx.ddb.send(new DescribeTableCommand({ TableName: ctx.table })), { name: 'ResourceNotFoundException' });
      await assert.rejects(() => ctx.s3.send(new HeadBucketCommand({ Bucket: ctx.bucket })));
      await assert.rejects(() => ctx.sqs.send(new GetQueueAttributesCommand({ QueueUrl: ctx.ownedQueueUrl, AttributeNames: ['QueueArn'] })));
    } finally { closeContext(ctx); }
  });
  await bootstrap(ctx);
  const app = createApp(ctx, { distDir: null });
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, body, options = {}) => {
    const response = await fetch(base + path, { ...options, method: options.method || (body === undefined ? 'GET' : 'POST'), headers: { 'content-type': 'application/json', ...options.headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
  const put = item => ctx.db.send(new PutCommand({ TableName: ctx.table, Item: item }));
  const discount = async (overrides = {}) => {
    const entry = { code: 'AHORRO10', type: 'percent', value: 10, active: true, minSubtotal: 0, maxUses: null, expiresAt: null, used: 0, version: 1, createdAt: new Date().toISOString(), ...overrides };
    await put({ pk: `DISCOUNT#${entry.code}`, ...entry });
    return entry;
  };
  const product = async (overrides = {}) => {
    const entry = { id: 'dynamic-centavos', name: 'Producto dinámico', price: 1001, stock: 20, ...overrides };
    await put({ pk: `PRODUCT#${entry.id}`, ...entry });
    return entry;
  };
  const setup = async () => {
    const result = await request('/api/admin/setup', { name: 'Admin Cupones', email: 'admin@example.test', password: `Discount-${randomUUID()}` }, { headers: { Origin: base } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const headers = { Origin: base, Cookie: result.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': result.body.csrfToken };
    return (path, body, options = {}) => request(path, body, { ...options, headers: { ...headers, ...options.headers } });
  };
  return { ctx, request, put, discount, product, setup, base };
}
const customer = { name: 'Cliente Cupones', email: 'cupones@example.test', address: 'Calle de prueba 10', city: 'Santo Domingo' };
const orderBody = (overrides = {}) => ({ customer, items: [{ productId: 'dynamic-centavos', quantity: 1 }], idempotencyKey: randomUUID(), ...overrides });

test('percent coupon checkout floors integer cents and atomically persists usage, stock, order and outbox', async t => {
  const f = await fixture(t);
  await f.product();
  await f.discount({ value: 33 });
  const result = await f.request('/api/orders', orderBody({ discountCode: ' ahorro10 ' }));
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const order = result.body.order;
  assert.equal(order.subtotal, 1001);
  assert.equal(order.discount, 330);
  assert.equal(order.total, 671);
  assert.equal(order.discountCode, 'AHORRO10');
  assert.equal(order.currency, 'DOP');
  assert.equal((await getItem(f.ctx, 'DISCOUNT#AHORRO10')).used, 1);
  assert.equal((await getItem(f.ctx, 'PRODUCT#dynamic-centavos')).stock, 19);
  assert.deepEqual((({ pk, ...o }) => o)(await getItem(f.ctx, `ORDER#${order.id}`)), order);
  assert.equal((await getItem(f.ctx, `OUTBOX#${order.id}`)).orderId, order.id);
});

test('fixed coupons cap their discount at subtotal and checkout without a coupon stays optional', async t => {
  const f = await fixture(t);
  await f.product();
  await f.discount({ type: 'fixed', value: 2000 });
  const discounted = await f.request('/api/orders', orderBody({ discountCode: 'AHORRO10' }));
  assert.equal(discounted.status, 201, JSON.stringify(discounted.body));
  assert.equal(discounted.body.order.discount, 1001);
  assert.equal(discounted.body.order.total, 0);
  const normal = await f.request('/api/orders', orderBody());
  assert.equal(normal.status, 201);
  assert.deepEqual([normal.body.order.subtotal, normal.body.order.discount, normal.body.order.total, normal.body.order.discountCode], [1001, 0, 1001, null]);
});

test('invalid, disabled, expired, minimum-subtotal and exhausted coupons reject rather than charging full price', async t => {
  const f = await fixture(t);
  await f.product();
  for (const [code, properties, expected] of [
    ['DISABLED', { active: false }, /desactivado/i],
    ['EXPIRED', { expiresAt: new Date(Date.now() - 60000).toISOString() }, /vencido/i],
    ['MINIMUM', { minSubtotal: 1002 }, /mínimo/i],
    ['USEDUP', { maxUses: 1, used: 1 }, /agotado/i],
  ]) {
    await f.discount({ code, ...properties });
    const result = await f.request('/api/orders', orderBody({ discountCode: code }));
    assert.ok([400, 409].includes(result.status), `${code}: ${JSON.stringify(result)}`);
    assert.match(result.body.error, expected);
    assert.equal((await getItem(f.ctx, `DISCOUNT#${code}`)).used, properties.used || 0);
  }
  for (const discountCode of ['UNKNOWN', '', 'a', 'hello world', null, 42]) {
    const result = await f.request('/api/orders', orderBody({ discountCode }));
    assert.equal(result.status, 400);
    assert.equal(typeof result.body.error, 'string');
  }
  assert.equal((await getItem(f.ctx, 'PRODUCT#dynamic-centavos')).stock, 20);
});

test('concurrent checkout permits only one final coupon use and rolls back every losing order', async t => {
  const f = await fixture(t);
  await f.product();
  await f.discount({ maxUses: 1 });
  const bodies = Array.from({ length: 8 }, () => orderBody({ discountCode: 'AHORRO10' }));
  const results = await Promise.all(bodies.map(body => f.request('/api/orders', body)));
  assert.equal(results.filter(r => r.status === 201).length, 1, JSON.stringify(results.map(r => r.status)));
  assert.equal(results.filter(r => r.status === 409).length, 7);
  for (const result of results.filter(r => r.status === 409)) assert.match(result.body.error, /cupón/i);
  assert.equal((await getItem(f.ctx, 'DISCOUNT#AHORRO10')).used, 1);
  assert.equal((await getItem(f.ctx, 'PRODUCT#dynamic-centavos')).stock, 19);
  for (let i = 0; i < bodies.length; i++) {
    const saved = await getItem(f.ctx, `IDEMPOTENCY#${bodies[i].idempotencyKey}`);
    assert.equal(Boolean(saved), results[i].status === 201);
  }
});

test('coupon retries replay the committed order before validating changed or expired coupon state', async t => {
  const f = await fixture(t);
  await f.product();
  await f.discount({ maxUses: 1 });
  const body = orderBody({ discountCode: ' ahorro10 ' });
  const results = await Promise.all(Array.from({ length: 8 }, () => f.request('/api/orders', body)));
  for (const result of results) {
    assert.equal(result.status, 201, JSON.stringify(results));
    assert.deepEqual(result.body.order, results[0].body.order);
  }
  const current = await getItem(f.ctx, 'DISCOUNT#AHORRO10');
  assert.equal(current.used, 1);
  await f.put({ ...current, active: false, value: 90, version: 2, expiresAt: new Date(Date.now() - 60000).toISOString() });
  const replay = await f.request('/api/orders', { ...body, discountCode: 'AHORRO10' });
  assert.equal(replay.status, 201);
  assert.deepEqual(replay.body.order, results[0].body.order);
  assert.equal((await getItem(f.ctx, 'PRODUCT#dynamic-centavos')).stock, 19);
  assert.equal((await getItem(f.ctx, 'DISCOUNT#AHORRO10')).used, 1);
  for (const changed of [{ ...body, discountCode: 'DIFFERENT' }, orderBody({ idempotencyKey: body.idempotencyKey })]) {
    assert.equal((await f.request('/api/orders', changed)).status, 409);
  }
});

test('public cart quote aggregates dynamic products and returns authoritative prices without reserving inventory or coupon', async t => {
  const f = await fixture(t);
  await f.product();
  await f.discount({ type: 'fixed', value: 500 });
  const result = await f.request('/api/cart/quote', { items: [{ productId: 'dynamic-centavos', quantity: 1 }, { productId: 'dynamic-centavos', quantity: 2 }], discountCode: ' ahorro10 ' });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body, {
    items: [{ productId: 'dynamic-centavos', name: 'Producto dinámico', quantity: 3, unitPrice: 1001 }],
    subtotal: 3003, discount: 500, total: 2503, discountCode: 'AHORRO10', currency: 'DOP',
  });
  assert.equal((await getItem(f.ctx, 'PRODUCT#dynamic-centavos')).stock, 20);
  assert.equal((await getItem(f.ctx, 'DISCOUNT#AHORRO10')).used, 0);
  const normal = await f.request('/api/cart/quote', { items: [{ productId: 'dynamic-centavos', quantity: 1 }] });
  assert.equal(normal.status, 200);
  assert.equal(normal.body.discountCode, null);
  assert.equal(normal.body.discount, 0);
  assert.equal(normal.body.total, 1001);
});

test('quote validates stock and the same strict checkout limits, ignoring no forged price fields', async t => {
  const f = await fixture(t);
  await f.product({ stock: 1 });
  const line = { productId: 'dynamic-centavos', quantity: 1 };
  const insufficient = await f.request('/api/cart/quote', { items: [{ ...line, quantity: 2 }] });
  assert.equal(insufficient.status, 409);
  assert.match(insufficient.body.error, /inventario/i);
  const invalid = [
    {}, { items: [] }, { items: Array.from({ length: 21 }, () => line) },
    ...[0, -1, 1.5, '1', 21, null].map(quantity => ({ items: [{ ...line, quantity }] })),
    { items: [{ ...line, quantity: 11 }, { ...line, quantity: 10 }] },
    { items: [line], total: -1 }, { items: [line], discount: -100 }, { items: [{ ...line, unitPrice: -1 }] },
    { items: [{ ...line, price: 0 }] }, { items: [{ ...line, name: 'Forged' }] },
    { items: [line], discountCode: null }, { items: [line], discountCode: 'bad code' },
  ];
  for (const body of invalid) assert.equal((await f.request('/api/cart/quote', body)).status, 400, JSON.stringify(body));
  assert.equal((await f.request('/api/cart/quote', { items: [{ productId: 'missing-product', quantity: 1 }] })).status, 404);
  await f.put({ pk: 'PRODUCT#wrong-product', id: 'different-product', name: 'Wrong', stock: 10, price: 10 });
  assert.equal((await f.request('/api/cart/quote', { items: [{ productId: 'wrong-product', quantity: 1 }] })).status, 404);
  assert.equal((await getItem(f.ctx, 'PRODUCT#dynamic-centavos')).stock, 1);
});

test('administrator can create canonical coupons with safe explicit defaults through authenticated CSRF-protected writes', async t => {
  const f = await fixture(t);
  const input = { code: ' ahorro-2026 ', type: 'percent', value: 15, active: true, minSubtotal: 1000, maxUses: 100, expiresAt: new Date(Date.now() + 3600000).toISOString() };
  assert.equal((await f.request('/api/admin/discounts', input, { headers: { Origin: f.base } })).status, 401);
  const admin = await f.setup();
  assert.equal((await admin('/api/admin/discounts', input, { headers: { 'X-CSRF-Token': '' } })).status, 403);
  assert.equal((await admin('/api/admin/discounts', input, { headers: { Origin: 'https://hostile.example' } })).status, 403);
  const result = await admin('/api/admin/discounts', input);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.deepEqual(result.body.discount, { ...input, code: 'AHORRO-2026', used: 0, version: 1, createdAt: result.body.discount.createdAt });
  assert.ok(Number.isFinite(Date.parse(result.body.discount.createdAt)));
  assert.deepEqual((({ pk, ...discount }) => discount)(await getItem(f.ctx, 'DISCOUNT#AHORRO-2026')), result.body.discount);
  assert.equal((await admin('/api/admin/discounts', input)).status, 409);
  const defaults = await admin('/api/admin/discounts', { code: 'FIXED', type: 'fixed', value: 100 });
  assert.equal(defaults.status, 201);
  assert.deepEqual([defaults.body.discount.active, defaults.body.discount.minSubtotal, defaults.body.discount.maxUses, defaults.body.discount.expiresAt], [true, 0, null, null]);
});

test('protected discount listing scans all DynamoDB pages and whitelists coupon fields without leaking admin or session secrets', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/admin/discounts')).status, 401);
  const admin = await f.setup();
  const entries = [];
  for (const code of ['FIRST', 'SECOND', 'THIRD']) {
    entries.push(await f.discount({ code }));
    await f.put({ pk: `DISCOUNT#${code}`, ...entries.at(-1), secretField: 'never-return-this' });
  }
  // More than DynamoDB's one-megabyte Scan page, without mocking the SDK.
  for (let i = 0; i < 6; i++) await f.put({ pk: `SECRET#${i}`, passwordHash: 'admin-secret', csrfToken: 'session-secret', padding: 'x'.repeat(220000) });
  const result = await admin('/api/admin/discounts');
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(result.body.discounts, entries);
  assert.doesNotMatch(JSON.stringify(result.body), /passwordHash|passwordSalt|csrfToken|session-secret|admin-secret|secretField|never-return-this|"pk"/);
});

test('protected coupon edits preserve usage and creation time while changing configuration and incrementing version', async t => {
  const f = await fixture(t);
  const admin = await f.setup();
  const before = await f.discount({ used: 5, value: 10, maxUses: 8 });
  const changed = { type: 'fixed', value: 501, active: false, minSubtotal: 500, maxUses: null, expiresAt: new Date(Date.now() + 3600000).toISOString() };
  assert.equal((await f.request('/api/admin/discounts/AHORRO10', changed, { method: 'PATCH', headers: { Origin: f.base } })).status, 401);
  assert.equal((await admin('/api/admin/discounts/AHORRO10', changed, { method: 'PATCH', headers: { 'X-CSRF-Token': '' } })).status, 403);
  const result = await admin('/api/admin/discounts/ahorro10', changed, { method: 'PATCH' });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.discount, { ...before, ...changed, version: 2 });
  assert.deepEqual((({ pk, ...entry }) => entry)(await getItem(f.ctx, 'DISCOUNT#AHORRO10')), result.body.discount);
  assert.equal((await admin('/api/admin/discounts/UNKNOWN', { active: false }, { method: 'PATCH' })).status, 404);
  assert.equal((await admin('/api/admin/discounts/bad%20code', { active: false }, { method: 'PATCH' })).status, 400);
});

test('discount management rejects negative, forged, out-of-range and past-expiration fields without writing changes', async t => {
  const f = await fixture(t);
  const admin = await f.setup();
  const valid = { code: 'VALID', type: 'percent', value: 10, active: true, minSubtotal: 0, maxUses: null, expiresAt: null };
  const invalidChanges = [
    { type: 'bogus' }, ...[-1, 0, 1.5, '10', 101].map(value => ({ value })),
    { type: 'fixed', value: 100000001 }, { minSubtotal: -1 }, { minSubtotal: 100000001 },
    ...[0, -1, 1.5, 1000001, '10'].map(maxUses => ({ maxUses })),
    { active: 'true' }, { expiresAt: 'not-a-date' }, { expiresAt: new Date(Date.now() - 60000).toISOString() },
    { used: 0 }, { version: 99 }, { total: -1 }, { discount: -100 }, { createdAt: new Date().toISOString() },
  ];
  const before = await f.discount({ code: 'VALID', used: 3 });
  for (const fields of invalidChanges) {
    assert.equal((await admin('/api/admin/discounts', { ...valid, code: 'INVALID', ...fields })).status, 400, JSON.stringify(fields));
    assert.equal((await admin('/api/admin/discounts/VALID', fields, { method: 'PATCH' })).status, 400, JSON.stringify(fields));
  }
  for (const code of ['', '-INVALID', 'AB', 'A'.repeat(33), 'BAD CODE', '<script>', null, 123]) {
    assert.equal((await admin('/api/admin/discounts', { ...valid, code })).status, 400);
  }
  assert.equal((await admin('/api/admin/discounts/VALID', {}, { method: 'PATCH' })).status, 400);
  assert.equal((await admin('/api/admin/discounts/VALID', { code: 'NEW' }, { method: 'PATCH' })).status, 400);
  assert.deepEqual((({ pk, ...entry }) => entry)(await getItem(f.ctx, 'DISCOUNT#VALID')), before);
  assert.equal(await getItem(f.ctx, 'DISCOUNT#INVALID'), undefined);
  const upper = await admin('/api/admin/discounts', { ...valid, code: 'BOUNDARY', value: 100, minSubtotal: 100000000, maxUses: 1000000 });
  assert.equal(upper.status, 201);
  const fixed = await admin('/api/admin/discounts', { ...valid, code: 'FIXED-MAX', type: 'fixed', value: 100000000 });
  assert.equal(fixed.status, 201);
  assert.equal((await admin('/api/admin/discounts/FIXED-MAX', { type: 'percent' }, { method: 'PATCH' })).status, 400);
});

test('simultaneous coupon edits conflict rather than overwriting the same version or losing usage', async t => {
  const f = await fixture(t);
  const admin = await f.setup();
  await f.discount({ used: 5 });
  const responses = await Promise.all(Array.from({ length: 8 }, (_, i) => admin('/api/admin/discounts/AHORRO10', { value: i + 1 }, { method: 'PATCH' })));
  assert.ok(responses.some(r => r.status === 409), JSON.stringify(responses));
  for (const response of responses) assert.ok([200, 409].includes(response.status), JSON.stringify(response));
  const saved = await getItem(f.ctx, 'DISCOUNT#AHORRO10');
  const successful = responses.filter(r => r.status === 200).sort((a, b) => a.body.discount.version - b.body.discount.version);
  assert.equal(saved.used, 5);
  assert.equal(saved.version, 1 + successful.length);
  assert.equal(saved.value, successful.at(-1).body.discount.value);
});

test('failed stock and forged order totals consume neither coupon uses nor idempotency and roll back all stock', async t => {
  const f = await fixture(t);
  await f.product({ id: 'enough-stock', stock: 10 });
  await f.product({ stock: 0 });
  await f.discount();
  const body = orderBody({ discountCode: 'AHORRO10', items: [{ productId: 'enough-stock', quantity: 2 }, { productId: 'dynamic-centavos', quantity: 1 }] });
  for (const forged of [{ total: -1 }, { subtotal: 0 }, { discount: 999999 }, { items: [{ productId: 'enough-stock', quantity: 1, unitPrice: -1 }] }]) {
    assert.equal((await f.request('/api/orders', { ...body, ...forged })).status, 400);
  }
  const failed = await f.request('/api/orders', body);
  assert.equal(failed.status, 409, JSON.stringify(failed.body));
  assert.equal((await getItem(f.ctx, 'DISCOUNT#AHORRO10')).used, 0);
  assert.equal((await getItem(f.ctx, 'PRODUCT#enough-stock')).stock, 10);
  assert.equal((await getItem(f.ctx, 'PRODUCT#dynamic-centavos')).stock, 0);
  assert.equal(await getItem(f.ctx, `IDEMPOTENCY#${body.idempotencyKey}`), undefined);
  const records = await f.ctx.db.send(new ScanCommand({ TableName: f.ctx.table, FilterExpression: 'begins_with(pk, :orders) OR begins_with(pk, :outbox)', ExpressionAttributeValues: { ':orders': 'ORDER#', ':outbox': 'OUTBOX#' }, ConsistentRead: true }));
  assert.deepEqual(records.Items, []);
  await f.product({ stock: 1 });
  const success = await f.request('/api/orders', body);
  assert.equal(success.status, 201, JSON.stringify(success.body));
  assert.equal((await getItem(f.ctx, 'DISCOUNT#AHORRO10')).used, 1);
  assert.equal((await getItem(f.ctx, 'PRODUCT#enough-stock')).stock, 8);
  assert.equal((await getItem(f.ctx, 'PRODUCT#dynamic-centavos')).stock, 0);
});

test('transaction coupon guards reject stale edits, deactivation, expiration and a newly exhausted use budget', async t => {
  const f = await fixture(t);
  await f.product();
  for (const [code, initial, mutate] of [
    ['EDITED', {}, snapshot => ({ ...snapshot, value: 90, version: 2 })],
    ['DISABLED', {}, snapshot => ({ ...snapshot, active: false })],
    ['EXHAUSTED', { maxUses: 1 }, snapshot => ({ ...snapshot, used: 1 })],
    ['ELAPSED', { expiresAt: new Date(Date.now() + 3600000).toISOString() }, snapshot => ({ ...snapshot, expiresAt: new Date(Date.now() - 60000).toISOString() })],
  ]) {
    await f.discount({ code, ...initial });
    const { coupon } = await resolveDiscount(f.ctx, code, 1001);
    await f.put(mutate(coupon));
    await assert.rejects(() => f.ctx.db.send(new TransactWriteCommand({ TransactItems: [
      ...discountTransaction(f.ctx, coupon),
      { Update: { TableName: f.ctx.table, Key: { pk: 'PRODUCT#dynamic-centavos' }, UpdateExpression: 'SET stock = stock - :one', ExpressionAttributeValues: { ':one': 1 } } },
      { Put: { TableName: f.ctx.table, Item: { pk: `ORDER#guard-${code}`, total: 1 } } },
    ] })), error => error.name === 'TransactionCanceledException' && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed');
    assert.equal((await getItem(f.ctx, 'PRODUCT#dynamic-centavos')).stock, 20);
    assert.equal(await getItem(f.ctx, `ORDER#guard-${code}`), undefined);
    assert.equal((await getItem(f.ctx, `DISCOUNT#${code}`)).used, code === 'EXHAUSTED' ? 1 : 0);
  }
});
