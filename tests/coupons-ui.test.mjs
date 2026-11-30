import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../web/api.mjs';
import * as store from '../web/store.mjs';

test('coupon code is canonicalized and included in the idempotent checkout payload', () => {
  assert.equal(typeof store.buildQuotePayload, 'function');
  const cart = [{ productId: 'mouse-drift', quantity: 2 }];
  assert.deepEqual(store.buildQuotePayload(cart, ' nexus10 '), { items: cart, discountCode: 'NEXUS10' });
  assert.throws(() => store.buildQuotePayload(cart, '<bad>'), /código/i);
  const products = [{ id: 'mouse-drift', price: 249900, stock: 25 }];
  const customer = { name: 'Cliente Demo', email: 'demo@example.test', address: 'Calle Demo 123', city: 'Ciudad Demo' };
  const payload = store.buildOrderPayload(customer, cart, products, ' nexus10 ');
  assert.equal(payload.discountCode, 'NEXUS10');
  const first = store.checkoutAttempt(null, payload, () => 'af3987f1-7f8e-4bf0-8460-c3d2365cb123');
  assert.equal(store.checkoutAttempt(JSON.stringify(first), payload, () => 'different').idempotencyKey, first.idempotencyKey);
  assert.equal(store.checkoutAttempt(JSON.stringify(first), { ...payload, discountCode: 'OTHER10' }, () => 'different').idempotencyKey, 'different');
});

test('coupon quote validates server arithmetic rather than accepting a forged total', () => {
  assert.equal(typeof api.readCartQuote, 'function', 'cart quote reader is required');
  const quote = { items: [{ productId: 'mouse-drift', name: 'Drift', quantity: 2, unitPrice: 249900 }], subtotal: 499800, discount: 49980, total: 449820, discountCode: 'NEXUS10', currency: 'DOP' };
  assert.deepEqual(api.readCartQuote(quote), quote);
  assert.throws(() => api.readCartQuote({ ...quote, total: 1 }), /cotización/i);
  assert.throws(() => api.readCartQuote({ ...quote, discount: 500000 }), /cotización/i);
  assert.throws(() => api.readCartQuote({ ...quote, subtotal: 1 }), /cotización/i);
  assert.throws(() => api.readCartQuote({ ...quote, currency: 'USD' }), /cotización/i);
});
