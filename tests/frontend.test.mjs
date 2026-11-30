import test from 'node:test';
import assert from 'node:assert/strict';
import * as store from '../web/store.mjs';
import * as api from '../web/api.mjs';
const { restoreCart } = store;

const products = [
  { id: 'gpu', name: 'NEXUS Vector', brand: 'NEXUS', category: 'Componentes', price: 1299900, stock: 3 },
  { id: 'mouse', name: 'PULSE Órbita', brand: 'PULSE', category: 'Periféricos', price: 149900, stock: 8 },
  { id: 'empty', name: 'ORBIT View', brand: 'ORBIT', category: 'Monitores', price: 999900, stock: 0 },
];

test('order view requires real order data and recognized backend status', () => {
  const order = { id: 'order-1', status: 'received', items: [{ productId: 'gpu', name: 'Vector', quantity: 1, unitPrice: 1299900 }], total: 1299900, currency: 'DOP', createdAt: '2026-11-29T12:00:00.000Z', trackingToken: 'test-token', customer: { name: 'Ana' } };
  assert.deepEqual(api.readOrder({ order }), order);
  assert.throws(() => api.readOrder({ order: { ...order, status: 'paid' } }), /pedido/i);
  assert.throws(() => api.readOrder({ order: { ...order, total: 'invalid' } }), /pedido/i);
  assert.throws(() => api.readOrder({ order: { ...order, trackingToken: '' } }), /pedido/i);
});

test('catalog response rejects invalid prices, duplicate IDs, and unsafe image URLs', () => {
  const full = products.map(p => ({ ...p, description: 'Demo', image: `/api/images/${p.id}.svg`, specs: ['Demo'] }));
  assert.deepEqual(api.readProducts({ products: full }), full);
  assert.throws(() => api.readProducts({ products: [...full, full[0]] }), /catálogo/i);
  assert.throws(() => api.readProducts({ products: [{ ...full[0], price: -2 }] }), /catálogo/i);
  assert.throws(() => api.readProducts({ products: [{ ...full[0], image: 'https://tracker.invalid/a' }] }), /catálogo/i);
  assert.throws(() => api.readProducts({}), /catálogo/i);
});

test('API never treats non-2xx or non-JSON responses as success', async () => {
  assert.deepEqual(await api.requestJson('/api/health', {}, async () => new Response('{"ok":true}')), { ok: true });
  await assert.rejects(() => api.requestJson('/api/orders', {}, async () => new Response('{"error":"Sin inventario"}', { status: 409 })), /Sin inventario/);
  await assert.rejects(() => api.requestJson('/api/orders', {}, async () => new Response('<html>proxy</html>', { status: 502 })), /502/);
  await assert.rejects(() => api.requestJson('/api/orders', {}, async () => new Response('{"message":"bad"}', { status: 400 })), /400/);
  await assert.rejects(() => api.requestJson('/api/products', {}, async () => new Response('<html>oops</html>')), /respuesta/i);
});

test('identical network retries reuse a valid UUID, changed checkout invalidates it', () => {
  const uuid = 'af3987f1-7f8e-4bf0-8460-c3d2365cb123';
  const payload = { customer: { name: 'Ana' }, items: [{ productId: 'gpu', quantity: 1 }] };
  const first = store.checkoutAttempt(null, payload, () => uuid);
  assert.equal(first.idempotencyKey, uuid);
  assert.equal(store.checkoutAttempt(JSON.stringify(first), payload, () => 'new').idempotencyKey, uuid);
  assert.equal(store.checkoutAttempt(JSON.stringify(first), { ...payload, items: [] }, () => 'new').idempotencyKey, 'new');
  assert.equal(store.checkoutAttempt('{broken', payload, () => 'new').idempotencyKey, 'new');
  assert.equal(store.checkoutAttempt(JSON.stringify({ ...first, idempotencyKey: 'invalid' }), payload, () => 'new').idempotencyKey, 'new');
});

test('checkout validates customer and stock before producing a canonical retry payload', () => {
  const customer = { name: '  Ana Demo  ', email: ' ana@example.test ', address: ' Calle Prueba 10 ', city: ' Santo Domingo ' };
  const payload = store.buildOrderPayload(customer, [{ productId: 'mouse', quantity: 1 }, { productId: 'gpu', quantity: 2 }], products);
  assert.equal(payload.customer.name, 'Ana Demo');
  assert.equal(payload.items[0].productId, 'gpu');
  assert.throws(() => store.buildOrderPayload({ ...customer, email: 'bad' }, payload.items, products), /correo/i);
  assert.throws(() => store.buildOrderPayload(customer, [], products), /carrito/i);
  assert.throws(() => store.buildOrderPayload(customer, [{ productId: 'gpu', quantity: 4 }], products), /inventario/i);
  assert.throws(() => store.buildOrderPayload({ ...customer, name: '' }, payload.items, products), /nombre/i);
});

test('checkout rejects names longer than the backend one hundred character limit', () => {
  const customer = { name: 'N'.repeat(101), email: 'demo@example.test', address: 'Calle Demo 123', city: 'Ciudad Demo' };
  assert.throws(() => store.buildOrderPayload(customer, [{ productId: 'mouse', quantity: 1 }], products), /nombre/i);
  assert.equal(store.buildOrderPayload({ ...customer, name: 'N'.repeat(100) }, [{ productId: 'mouse', quantity: 1 }], products).customer.name.length, 100);
});

test('catalog search ignores accents, applies category, and sorts without mutating source', () => {
  assert.deepEqual(store.selectProducts(products, 'orbita', 'Todos', 'featured').map(p => p.id), ['mouse']);
  assert.deepEqual(store.selectProducts(products, '', 'Componentes', 'price-asc').map(p => p.id), ['gpu']);
  assert.deepEqual(store.selectProducts(products, '', 'Todos', 'price-asc').map(p => p.id), ['mouse', 'empty', 'gpu']);
  assert.deepEqual(store.selectProducts(products, '', 'Todos', 'price-desc').map(p => p.id), ['gpu', 'empty', 'mouse']);
  assert.equal(products[0].id, 'gpu');
  assert.match(store.formatMoney(1299900), /12[.,]999/);
});

test('quantity updates clamp to stock, remove zero, and calculate integer totals', () => {
  assert.deepEqual(store.changeQuantity([], 'gpu', 20, products), [{ productId: 'gpu', quantity: 3 }]);
  assert.deepEqual(store.changeQuantity([{ productId: 'gpu', quantity: 2 }], 'gpu', -1, products), []);
  assert.deepEqual(store.changeQuantity([], 'missing', 1, products), []);
  assert.deepEqual(store.changeQuantity([], 'gpu', NaN, products), []);
  assert.equal(store.cartTotal([{ productId: 'gpu', quantity: 2 }, { productId: 'mouse', quantity: 1 }], products), 2749700);
});

test('cart and restored quantities respect the server limit of twenty even with larger stock', () => {
  const abundant = [{ ...products[1], stock: 25 }];
  assert.equal(store.changeQuantity([], 'mouse', 25, abundant)[0].quantity, 20);
  assert.equal(store.restoreCart(JSON.stringify([{ productId: 'mouse', quantity: 25 }]), abundant)[0].quantity, 20);
  assert.throws(() => store.buildOrderPayload({ name: 'Cliente Demo', email: 'demo@example.test', address: 'Calle Demo 123', city: 'Ciudad Demo' }, [{ productId: 'mouse', quantity: 21 }], abundant), /20|veinte/i);
});

test('restores only inventory-backed cart quantities and rejects corrupted storage', () => {
  assert.deepEqual(restoreCart('{broken', products), []);
  assert.deepEqual(restoreCart(JSON.stringify({ bad: true }), products), []);
  assert.deepEqual(restoreCart(JSON.stringify([
    { productId: 'gpu', quantity: 99 }, { productId: 'mouse', quantity: -1 },
    { productId: 'unknown', quantity: 2 }, { productId: 'empty', quantity: 1 },
    { productId: 'gpu', quantity: 1 }, { productId: 'mouse', quantity: 1.5 },
  ]), products), [{ productId: 'gpu', quantity: 3 }]);
});
