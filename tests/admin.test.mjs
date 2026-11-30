import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { GetCommand, PutCommand, UpdateCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { GetQueueAttributesCommand } from '@aws-sdk/client-sqs';

async function fixture(t) {
  const backend = await import('../server/app.mjs');
  const ctx = backend.createContext({ prefix: `nexus-test-admin-${randomUUID()}` });
  // LocalStack persistence snapshots occasionally hold requests beyond 5s.
  // Keep the production timeout unchanged; allow a bounded integration-only window.
  for (const client of [ctx.ddb, ctx.s3, ctx.sqs]) client.config.requestHandler.updateHttpClientConfig('requestTimeout', 30000);
  let server;
  const start = async () => { server = await new Promise(resolve => { const s = backend.createApp(ctx, { distDir: false }).listen(0, '127.0.0.1', () => resolve(s)); }); return `http://127.0.0.1:${server.address().port}`; };
  t.after(async () => {
    try {
      if (server) await new Promise(resolve => server.close(resolve));
      await backend.cleanup(ctx);
      await assert.rejects(ctx.ddb.send(new DescribeTableCommand({ TableName: ctx.table })), { name: 'ResourceNotFoundException' });
      await assert.rejects(ctx.s3.send(new HeadBucketCommand({ Bucket: ctx.bucket })), error => ['NotFound', 'NoSuchBucket'].includes(error.name));
      await assert.rejects(ctx.sqs.send(new GetQueueAttributesCommand({ QueueUrl: ctx.ownedQueueUrl, AttributeNames: ['QueueArn'] })), error => ['QueueDoesNotExist', 'AWS.SimpleQueueService.NonExistentQueue'].includes(error.name));
    } finally { backend.closeContext(ctx); }
  });
  await backend.bootstrap(ctx);
  const f = { ...backend, ctx, base: await start(), cookie: '', csrf: '' };
  f.restart = async () => { await new Promise(resolve => server.close(resolve)); f.base = await start(); };
  f.request = async (path, { method = 'GET', body, headers = {}, auth = true } = {}) => {
    const requestHeaders = { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { Origin: f.base } : {}), ...(auth && f.cookie ? { Cookie: f.cookie, 'X-CSRF-Token': f.csrf } : {}), ...headers };
    // Native fetch replaces Host; raw HTTP is required to test hostile hosts.
    if (headers.Host) return new Promise((resolve, reject) => {
      const req = httpRequest(f.base + path, { method, headers: requestHeaders }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: new Headers(res.headers), body: JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end(body !== undefined ? JSON.stringify(body) : undefined);
    });
    const res = await fetch(f.base + path, { method, headers: requestHeaders, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const content = await res.text();
    return { status: res.status, headers: res.headers, body: content ? JSON.parse(content) : null };
  };
  f.setup = async () => {
    f.password = randomBytes(32).toString('base64url');
    const result = await f.request('/api/admin/setup', { method: 'POST', body: { name: 'Test Admin', email: 'admin@example.test', password: f.password } });
    assert.equal(result.status, 201);
    f.cookie = result.headers.get('set-cookie').split(';')[0];
    f.csrf = result.body.csrfToken;
    return result;
  };
  return f;
}
const read = async (f, pk) => (await f.ctx.db.send(new GetCommand({ TableName: f.ctx.table, Key: { pk }, ConsistentRead: true }))).Item;
test('setup rejects missing, null, external and cross-site origins and hostile Host headers', async t => {
  const f = await fixture(t);
  const body = { name: 'Test Admin', email: 'admin@example.test', password: randomBytes(32).toString('hex') };
  for (const headers of [
    { Origin: 'https://hostile.example' }, { Origin: 'null' }, { Origin: '' },
    { Origin: f.base, 'Sec-Fetch-Site': 'cross-site' },
    { Host: 'hostile.example', Origin: 'http://hostile.example' },
    { Host: '127.0.0.1.evil.test:4310', Origin: 'http://127.0.0.1.evil.test:4310' },
    { Origin: 'http://localhost:5180' }, { Origin: 'http://127.0.0.1:5181' },
  ]) {
    const result = await f.request('/api/admin/setup', { method: 'POST', body, headers });
    assert.equal(result.status, 403);
    assert.equal(result.headers.get('cache-control'), 'no-store');
  }
  assert.equal(await read(f, 'ADMIN#primary'), undefined);
  const accepted = await f.request('/api/admin/setup', { method: 'POST', body, headers: { Origin: 'http://127.0.0.1:5180', 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(accepted.status, 201);
});

test('login authenticates the salted password and rotates the presented session across app restarts', async t => {
  const f = await fixture(t);
  await f.setup();
  const oldCookie = f.cookie;
  const oldCsrf = f.csrf;
  for (const body of [{ email: 'admin@example.test', password: 'incorrect-password' }, { email: 'other@example.test', password: f.password }]) {
    const failed = await f.request('/api/admin/login', { method: 'POST', body });
    assert.equal(failed.status, 401);
    assert.equal(failed.headers.get('set-cookie'), null);
    assert.ok(!JSON.stringify(failed.body).includes('passwordHash'));
  }
  const result = await f.request('/api/admin/login', { method: 'POST', body: { email: 'ADMIN@EXAMPLE.TEST', password: f.password } });
  assert.equal(result.status, 200);
  f.cookie = result.headers.get('set-cookie').split(';')[0];
  f.csrf = result.body.csrfToken;
  assert.notEqual(f.cookie, oldCookie);
  assert.notEqual(f.csrf, oldCsrf);
  assert.equal((await f.request('/api/admin/session', { headers: { Cookie: oldCookie } })).body.admin, null);
  const oldPk = `SESSION#${createHash('sha256').update(oldCookie.split('=')[1]).digest('hex')}`;
  assert.equal(await read(f, oldPk), undefined);
  await f.restart();
  assert.deepEqual((await f.request('/api/admin/session')).body, result.body);
});

test('login limits five failures per fifteen minutes even when email and forwarded IP change', async t => {
  const f = await fixture(t);
  await f.setup();
  for (let i = 0; i < 5; i++) {
    const result = await f.request('/api/admin/login', { method: 'POST', body: { email: `wrong${i}@example.test`, password: randomBytes(20).toString('hex') }, headers: { 'X-Forwarded-For': `192.0.2.${i}` } });
    assert.equal(result.status, 401);
  }
  const blocked = await f.request('/api/admin/login', { method: 'POST', body: { email: 'admin@example.test', password: f.password } });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 890);
  assert.ok(Number(blocked.headers.get('retry-after')) <= 900);
  assert.equal(blocked.headers.get('cache-control'), 'no-store');
  assert.equal(blocked.headers.get('set-cookie'), null);
});

test('logout requires authentication, same-origin and constant-time checked CSRF then deletes the durable session', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/admin/logout', { method: 'POST', auth: false })).status, 401);
  await f.setup();
  for (const headers of [{ 'X-CSRF-Token': '' }, { 'X-CSRF-Token': 'bad' }, { 'X-CSRF-Token': '0'.repeat(64) }, { Origin: 'https://hostile.example' }, { Origin: '' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await f.request('/api/admin/logout', { method: 'POST', headers })).status, 403);
  }
  const cookie = f.cookie;
  const pk = `SESSION#${createHash('sha256').update(cookie.split('=')[1]).digest('hex')}`;
  const result = await f.request('/api/admin/logout', { method: 'POST' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.match(result.headers.get('set-cookie'), /^nexus_admin=;/);
  assert.equal(await read(f, pk), undefined);
  assert.equal((await f.request('/api/admin/session')).body.admin, null);
  assert.equal((await f.request('/api/admin/logout', { method: 'POST' })).status, 401);
  await f.restart();
  assert.equal((await f.request('/api/admin/session')).body.admin, null);
});

test('public catalog paginates PRODUCT records, keeps seed order then custom IDs and whitelists fields', async t => {
  const f = await fixture(t);
  const seeds = (await f.request('/api/products')).body.products;
  const custom = Array.from({ length: 8 }, (_, i) => product(`test-custom-${i}`));
  for (const p of custom) await f.ctx.db.send(new PutCommand({ TableName: f.ctx.table, Item: { pk: `PRODUCT#${p.id}`, ...p, image: `/api/images/${p.id}.svg`, privateNotes: 'x'.repeat(160000) } }));
  await f.ctx.db.send(new PutCommand({ TableName: f.ctx.table, Item: { pk: 'ADMIN#invisible', name: 'Must never leak' } }));
  const result = await f.request('/api/products');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.products, [...seeds, ...custom.map(p => ({ ...p, image: `/api/images/${p.id}.svg` }))]);
  assert.ok(!JSON.stringify(result.body).includes('privateNotes'));
  const { listProducts } = await import('../server/products.mjs');
  assert.deepEqual(await listProducts(f.ctx), result.body.products);
});

test('admin catalog requires a live persisted session and never exposes private fields', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/admin/products')).status, 401);
  await f.setup();
  await f.ctx.db.send(new UpdateCommand({ TableName: f.ctx.table, Key: { pk: 'PRODUCT#mouse-drift' }, UpdateExpression: 'SET privateNotes = :secret', ExpressionAttributeValues: { ':secret': 'never expose' } }));
  const result = await f.request('/api/admin/products');
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(result.body, (await f.request('/api/products')).body);
  assert.equal(result.body.products.find(p => p.id === 'mouse-drift').privateNotes, undefined);
  const pk = `SESSION#${createHash('sha256').update(f.cookie.split('=')[1]).digest('hex')}`;
  await f.ctx.db.send(new UpdateCommand({ TableName: f.ctx.table, Key: { pk }, UpdateExpression: 'SET expiresAt = :past', ExpressionAttributeValues: { ':past': 1 } }));
  assert.equal((await f.request('/api/admin/products')).status, 401);
  assert.deepEqual((await f.request('/api/admin/session')).body, { admin: null, csrfToken: null, needsSetup: false });
  assert.equal((await f.request('/api/admin/products', { headers: { Cookie: 'nexus_admin=bad' } })).status, 401);
  assert.equal((await f.request('/api/admin/products', { headers: { Cookie: `${f.cookie}; ${f.cookie}` } })).status, 401);
});

test('admin creates validated immutable IDs with server-generated SVG assets and duplicate protection', async t => {
  const f = await fixture(t);
  const route = '/api/admin/products';
  assert.equal((await f.request(route, { method: 'POST', body: product() })).status, 401);
  await f.setup();
  assert.equal((await f.request(route, { method: 'POST', body: product(), headers: { 'X-CSRF-Token': '' } })).status, 403);
  for (const changed of [
    { id: '../bad' }, { id: 'A' }, { id: 'a'.repeat(61) }, { name: 'a' }, { name: 'a'.repeat(121) }, { brand: 'a' }, { brand: 'a'.repeat(61) },
    { category: 'Unknown' }, { description: 'x' }, { description: 'x'.repeat(1001) }, { price: -1 }, { price: 0 }, { price: 1.5 }, { price: 100000001 }, { price: '100' },
    { stock: -1 }, { stock: 100001 }, { stock: 1.5 }, { specs: [] }, { specs: Array(9).fill('spec') }, { specs: [''] }, { specs: ['x'.repeat(121)] },
    { image: 'https://external.example/image.svg' }, { svg: '<svg onload="alert(1)"/>' }, { shape: 'gpu' }, { color: 'red' }, { pk: 'ADMIN#primary' },
  ]) assert.equal((await f.request(route, { method: 'POST', body: { ...product(), ...changed } })).status, 400);
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  const { illustration } = await import('../server/catalog.mjs');
  const shapes = { Componentes: 'cpu', 'Periféricos': 'keyboard', Monitores: 'monitor', Laptops: 'laptop' };
  for (const [index, category] of Object.keys(shapes).entries()) {
    const body = { ...product(`created-${index}`), category, name: '<script>Not in SVG</script>', description: 'Description with <>& safely outside SVG' };
    const result = await f.request(route, { method: 'POST', body });
    assert.equal(result.status, 201);
    const expected = { ...body, image: `/api/images/${body.id}.svg` };
    assert.deepEqual(result.body, { product: expected });
    assert.deepEqual(await read(f, `PRODUCT#${body.id}`), { pk: `PRODUCT#${body.id}`, ...expected });
    const object = await f.ctx.s3.send(new GetObjectCommand({ Bucket: f.ctx.bucket, Key: `${body.id}.svg` }));
    const svg = await object.Body.transformToString();
    assert.equal(svg, illustration({ shape: shapes[category], color: '#a78bfa' }));
    assert.ok(!svg.includes('<script>'));
    assert.equal((await f.request(route, { method: 'POST', body: { ...body, price: 1 } })).status, 409);
    assert.deepEqual(await read(f, `PRODUCT#${body.id}`), { pk: `PRODUCT#${body.id}`, ...expected });
    assert.ok((await f.request('/api/products')).body.products.some(p => p.id === body.id));
  }
});

test('S3 failure keeps a new article unpublished and identical retry completes publication', async t => {
  const f = await fixture(t);
  await f.setup();
  const body = product('retry-after-s3');
  const bucket = f.ctx.bucket;
  let failed;
  try {
    f.ctx.bucket = `nexus-test-missing-${randomUUID()}`;
    failed = await f.request('/api/admin/products', { method: 'POST', body });
  } finally { f.ctx.bucket = bucket; }
  assert.equal(failed.status, 503);
  assert.equal((await f.request('/api/products')).body.products.some(p => p.id === body.id), false, 'an incomplete article must not be published');
  assert.equal((await f.request('/api/admin/products')).body.products.some(p => p.id === body.id), false);
  const checkout = await f.request('/api/orders', { method: 'POST', body: { customer: { name: 'Test Buyer', email: 'buyer@example.test', address: 'Test Road 123', city: 'Test City' }, items: [{ productId: body.id, quantity: 1 }], idempotencyKey: randomUUID() } });
  assert.equal(checkout.status, 404);
  assert.equal((await f.request('/api/images/retry-after-s3.svg')).status, 404);
  const retry = await f.request('/api/admin/products', { method: 'POST', body });
  assert.equal(retry.status, 201);
  assert.equal((await f.request('/api/products')).body.products.some(p => p.id === body.id), true);
  assert.equal((await fetch(f.base + retry.body.product.image)).status, 200);
  assert.equal((await read(f, `PRODUCT#${body.id}`)).imagePending, undefined);
});

test('dynamic image route streams only existing PRODUCT SVG keys with restrictive image headers', async t => {
  const f = await fixture(t);
  await f.setup();
  const result = await f.request('/api/admin/products', { method: 'POST', body: product('new-svg') });
  assert.equal(result.status, 201);
  const response = await fetch(f.base + result.body.product.image);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  const stored = await f.ctx.s3.send(new GetObjectCommand({ Bucket: f.ctx.bucket, Key: 'new-svg.svg' }));
  assert.equal(await response.text(), await stored.Body.transformToString());
  for (const key of ['missing.svg', 'new-svg.png', 'NEW.svg', 'new-svg.svg.svg', '%2e%2e%2fnew-svg.svg', 'new-svg%2f.svg', `${'a'.repeat(61)}.svg`]) assert.equal((await fetch(`${f.base}/api/images/${key}`)).status, 404);
});

test('partial product updates preserve unrelated attributes and compare expected stock against checkout atomically', async t => {
  const f = await fixture(t);
  const route = '/api/admin/products/custom-patch';
  assert.equal((await f.request(route, { method: 'PATCH', body: { price: 1 } })).status, 401);
  await f.setup();
  const created = await f.request('/api/admin/products', { method: 'POST', body: product('custom-patch') });
  assert.equal(created.status, 201);
  await f.ctx.db.send(new UpdateCommand({ TableName: f.ctx.table, Key: { pk: 'PRODUCT#custom-patch' }, UpdateExpression: 'SET privateNotes = :notes', ExpressionAttributeValues: { ':notes': 'preserve me' } }));
  assert.equal((await f.request(route, { method: 'PATCH', body: { price: 1 }, headers: { 'X-CSRF-Token': '' } })).status, 403);
  for (const body of [{}, { id: 'changed' }, { image: '/bad.svg' }, { price: -1 }, { stock: -1, expectedStock: 5 }, { expectedStock: 5 }, { stock: 6, expectedStock: -1 }, { extra: 'bad' }, { specs: [] }]) assert.equal((await f.request(route, { method: 'PATCH', body })).status, 400);
  const changed = { name: 'Renamed Product', brand: 'NEW', category: 'Laptops', description: 'New description', price: 99000, specs: ['New spec'] };
  const result = await f.request(route, { method: 'PATCH', body: changed });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.product, { ...created.body.product, ...changed });
  assert.deepEqual(await read(f, 'PRODUCT#custom-patch'), { pk: 'PRODUCT#custom-patch', ...result.body.product, privateNotes: 'preserve me' });
  const sale = await f.request('/api/orders', { method: 'POST', body: { customer: { name: 'Test Buyer', email: 'buyer@example.test', address: 'Test Road 123', city: 'Test City' }, items: [{ productId: 'custom-patch', quantity: 1 }], idempotencyKey: randomUUID() } });
  assert.equal(sale.status, 201);
  assert.equal(sale.body.order.total, changed.price);
  assert.equal((await f.request(route, { method: 'PATCH', body: { stock: 8 } })).status, 409);
  assert.equal((await f.request(route, { method: 'PATCH', body: { stock: 8, expectedStock: 5 } })).status, 409);
  assert.equal((await read(f, 'PRODUCT#custom-patch')).stock, 4);
  const race = await Promise.all([7, 9].map(stock => f.request(route, { method: 'PATCH', body: { stock, expectedStock: 4 } })));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const winning = race.find(r => r.status === 200).body.product;
  assert.deepEqual(await read(f, 'PRODUCT#custom-patch'), { pk: 'PRODUCT#custom-patch', ...winning, privateNotes: 'preserve me' });
  assert.equal((await f.request('/api/admin/products/missing', { method: 'PATCH', body: { price: 1 } })).status, 404);
  const seedBefore = await read(f, 'PRODUCT#mouse-drift');
  const seed = await f.request('/api/admin/products/mouse-drift', { method: 'PATCH', body: { price: 444, stock: 0, expectedStock: seedBefore.stock } });
  assert.equal(seed.status, 200);
  await f.bootstrap(f.ctx);
  assert.deepEqual(await read(f, 'PRODUCT#mouse-drift'), { ...seedBefore, price: 444, stock: 0 });
  assert.deepEqual((await f.request('/api/products')).body.products.find(p => p.id === 'custom-patch'), winning);
});

test('discount routes share durable admin authentication and write protection before API fallback', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/admin/discounts')).status, 401);
  await f.setup();
  const result = await f.request('/api/admin/discounts');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { discounts: [] });
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal((await f.request('/api/admin/discounts', { method: 'POST', body: { code: 'TESTADMIN', type: 'percent', value: 10 }, headers: { 'X-CSRF-Token': '' } })).status, 403);
});

test('all admin errors are no-store even malformed JSON and reads reject hostile Host headers', async t => {
  const f = await fixture(t);
  const malformed = await fetch(`${f.base}/api/admin/setup`, { method: 'POST', headers: { Origin: f.base, 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.headers.get('cache-control'), 'no-store');
  assert.equal((await f.request('/api/admin/session', { headers: { Host: 'hostile.example' } })).status, 403);
  assert.equal((await f.request('/api/admin/missing')).headers.get('cache-control'), 'no-store');
});

test('invalid login credentials are unauthorized even when the incorrect password is short', async t => {
  const f = await fixture(t);
  await f.setup();
  const result = await f.request('/api/admin/login', { method: 'POST', body: { email: 'admin@example.test', password: 'wrong' } });
  assert.equal(result.status, 401);
  assert.deepEqual(result.body, { error: 'Credenciales inválidas' });
});

test('setup enforces strict password input and a concurrent first-run race creates exactly one administrator', async t => {
  const f = await fixture(t);
  const valid = { name: 'Test Admin', email: 'admin@example.test', password: randomBytes(32).toString('hex') };
  for (const body of [{ ...valid, password: 'x'.repeat(11) }, { ...valid, password: 'x'.repeat(129) }, { ...valid, email: 'bad' }, { ...valid, name: 'x' }, { ...valid, role: 'owner' }]) assert.equal((await f.request('/api/admin/setup', { method: 'POST', body })).status, 400);
  assert.equal(await read(f, 'ADMIN#primary'), undefined);
  const applicants = [valid, { name: 'Second Admin', email: 'second@example.test', password: randomBytes(32).toString('hex') }];
  const results = await Promise.all(applicants.map(body => f.request('/api/admin/setup', { method: 'POST', body })));
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  const winner = results.findIndex(result => result.status === 201);
  assert.equal(results[1 - winner].headers.get('set-cookie'), null);
  const admin = await read(f, 'ADMIN#primary');
  assert.equal(admin.email, applicants[winner].email);
  const stored = await f.ctx.db.send(new ScanCommand({ TableName: f.ctx.table, FilterExpression: 'begins_with(pk, :prefix)', ExpressionAttributeValues: { ':prefix': 'SESSION#' } }));
  assert.equal(stored.Items.length, 1);
  const wrong = await f.request('/api/admin/login', { method: 'POST', body: { email: applicants[winner].email, password: applicants[1 - winner].password } });
  assert.equal(wrong.status, 401);
});

const product = (id = 'custom-item') => ({ id, name: 'Custom Hardware', brand: 'TEST', category: 'Componentes', description: 'Original test product', price: 12500, stock: 5, specs: ['Safe original illustration'] });

test('first visit has no default administrator and all admin responses are no-store', async t => {
  const f = await fixture(t);
  const result = await f.request('/api/admin/session');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { admin: null, csrfToken: null, needsSetup: true });
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(await read(f, 'ADMIN#primary'), undefined);
});

test('one-time setup salts the password and issues a durable opaque session without returning secrets', async t => {
  const f = await fixture(t);
  const result = await f.setup();
  assert.deepEqual(result.body.admin, { id: 'primary', name: 'Test Admin', email: 'admin@example.test' });
  assert.equal(result.body.needsSetup, false);
  assert.match(result.body.csrfToken, /^[a-f0-9]{64}$/);
  const cookie = result.headers.get('set-cookie');
  assert.match(cookie, /^nexus_admin=[a-f0-9]{64};/);
  for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Path=/api/admin', 'Max-Age=28800']) assert.ok(cookie.includes(attribute));
  assert.equal(/; Secure/.test(cookie), false);
  const admin = await read(f, 'ADMIN#primary');
  assert.equal(admin.password, undefined);
  assert.match(admin.passwordSalt, /^[a-f0-9]{32,}$/);
  assert.match(admin.passwordHash, /^[a-f0-9]{128}$/);
  assert.ok(!JSON.stringify(admin).includes(f.password));
  const token = f.cookie.split('=')[1];
  const session = await read(f, `SESSION#${createHash('sha256').update(token).digest('hex')}`);
  assert.equal(session.csrfToken, f.csrf);
  assert.equal(session.adminId, 'primary');
  assert.ok(session.expiresAt > Date.now() / 1000);
  assert.ok(!JSON.stringify(session).includes(token));
  assert.ok(!JSON.stringify(result.body).includes(admin.passwordHash));
  assert.ok(!JSON.stringify(result.body).includes(f.password));
  assert.deepEqual((await f.request('/api/admin/session')).body, result.body);
  const second = await f.request('/api/admin/setup', { method: 'POST', body: { name: 'Other Admin', email: 'other@example.test', password: randomBytes(32).toString('hex') } });
  assert.equal(second.status, 409);
  assert.deepEqual(await read(f, 'ADMIN#primary'), admin);
});
