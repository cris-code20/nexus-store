import test from 'node:test';
import assert from 'node:assert/strict';

import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

const model = await import('../web/admin-model.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
  throw error;
});

test('decimal DOP input becomes exact integer centavos without floating-point rounding', () => {
  assert.equal(typeof model.parseDop, 'function');
  assert.equal(model.parseDop('19.99'), 1999);
  assert.equal(model.parseDop('0.29'), 29);
  assert.equal(model.parseDop('1000000'), 100000000);
  assert.equal(model.parseDop(' 12.5 '), 1250);
  assert.equal(model.parseDop('0', { allowZero: true }), 0);
  for (const invalid of ['0', '-1', '1.234', '1e3', '1,20', '', 'Infinity', '1000000.01']) {
    assert.throws(() => model.parseDop(invalid), /monto|decimal|precio/i);
  }
});

test('product editing sends only changed fields and uses the original inventory snapshot', () => {
  assert.equal(typeof model.productPayload, 'function');
  const original = { id: 'nexus-one', name: 'Nexus One', brand: 'NEXUS', category: 'Componentes', description: 'Procesador local', price: 1999, stock: 7, specs: ['Ocho núcleos'] };
  const form = { ...original, price: '19.99', stock: '7', specs: 'Ocho núcleos' };
  assert.deepEqual(model.productPayload(form, original), {});
  assert.deepEqual(model.productPayload({ ...form, name: 'Nexus Dos' }, original), { name: 'Nexus Dos' });
  assert.deepEqual(model.productPayload({ ...form, stock: '5' }, original), { stock: 5, expectedStock: 7 });
  assert.deepEqual(model.productPayload(form), original);
  assert.throws(() => model.productPayload({ ...form, id: 'BAD ID' }), /código/i);
  assert.throws(() => model.productPayload({ ...form, stock: '1.5' }), /inventario/i);
  assert.throws(() => model.productPayload({ ...form, specs: '' }), /especificaciones/i);
});

test('discount configuration validates percent, exact fixed amounts, nullable limits and future local expiry', () => {
  assert.equal(typeof model.discountPayload, 'function');
  const now = new Date('2030-01-01T00:00:00Z').getTime();
  const form = { code: 'NEXUS_20', type: 'percent', value: '20', active: true, minSubtotal: '0', maxUses: '', expiresAt: '' };
  assert.deepEqual(model.discountPayload(form, null, now), { code: 'NEXUS_20', type: 'percent', value: 20, active: true, minSubtotal: 0, maxUses: null, expiresAt: null });
  const localFuture = '2031-06-15T18:30';
  const configured = model.discountPayload({ ...form, type: 'fixed', value: '19.99', minSubtotal: '100.29', maxUses: '8', expiresAt: localFuture }, null, now);
  assert.equal(configured.value, 1999);
  assert.equal(configured.minSubtotal, 10029);
  assert.equal(configured.maxUses, 8);
  assert.equal(configured.expiresAt, new Date(localFuture).toISOString());
  const edit = model.discountPayload({ ...form, used: 88, version: 4 }, { code: 'NEXUS_20', used: 3 }, now);
  assert.equal('code' in edit, false);
  assert.equal('used' in edit, false);
  assert.equal('version' in edit, false);
  for (const invalid of [{ code: 'bad code' }, { value: '101' }, { value: '2.5' }, { maxUses: '0' }, { expiresAt: '2020-01-01T12:00' }, { expiresAt: 'not a date' }]) {
    assert.throws(() => model.discountPayload({ ...form, ...invalid }, null, now));
  }
});

test('admin requests use same-origin cookies and in-memory CSRF only for protected writes', async () => {
  assert.equal(typeof model.adminRequest, 'function');
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, ...options });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  await model.adminRequest('/session', { fetchImpl, csrfToken: 'memory-only' });
  await model.adminRequest('/login', { method: 'POST', body: { email: 'test@example.invalid', password: randomBytes(18).toString('hex') }, fetchImpl });
  await model.adminRequest('/products', { method: 'POST', body: { name: 'Test' }, csrfToken: 'memory-only', fetchImpl });
  assert.equal(calls[0].url, '/api/admin/session');
  for (const call of calls) assert.equal(call.credentials, 'same-origin');
  assert.equal(calls[0].headers['X-CSRF-Token'], undefined);
  assert.equal(calls[1].headers['X-CSRF-Token'], undefined);
  assert.equal(calls[2].headers['X-CSRF-Token'], 'memory-only');
  assert.deepEqual(JSON.parse(calls[2].body), { name: 'Test' });
  await assert.rejects(model.adminRequest('/logout', { method: 'POST', fetchImpl }), /sesión/i);
  assert.equal(calls.length, 3);
});

test('failed requests retain HTTP status even with HTML errors and never report unavailable writes as success', async () => {
  for (const status of [401, 403, 409, 503]) {
    await assert.rejects(model.adminRequest('/products', {
      fetchImpl: async () => ({ ok: false, status, json: async () => { throw new SyntaxError('HTML'); } }),
    }), error => error.status === status && /solicitud|sesión|disponible|conflicto/i.test(error.message));
  }
  await assert.rejects(model.adminRequest('/logout', {
    method: 'POST', csrfToken: 'memory-only',
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ error: 'DynamoDB no disponible' }) }),
  }), error => error.status === 503 && /no disponible/i.test(error.message));
  await assert.rejects(model.adminRequest('/session', { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), /conexión/i);
  await assert.rejects(model.adminRequest('/session', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => null }) }), /respuesta/i);
});

test('setup requires matching 12–128 character credentials while login never sends confirmation or name', () => {
  assert.equal(typeof model.credentialsPayload, 'function');
  const password = randomBytes(18).toString('hex');
  const form = { name: 'Administrador local', email: 'admin@example.invalid', password, confirm: password };
  assert.deepEqual(Object.keys(model.credentialsPayload(form, true)).sort(), ['email', 'name', 'password']);
  assert.deepEqual(Object.keys(model.credentialsPayload(form, false)).sort(), ['email', 'password']);
  assert.throws(() => model.credentialsPayload({ ...form, confirm: randomBytes(18).toString('hex') }, true), /coinciden/i);
  assert.throws(() => model.credentialsPayload({ ...form, password: randomBytes(3).toString('hex') }, true), /12.*128/);
  assert.throws(() => model.credentialsPayload({ ...form, password: randomBytes(100).toString('hex') }, true), /12.*128/);
  assert.throws(() => model.credentialsPayload({ ...form, email: 'invalid' }, true), /correo/i);
});

test('session reader rejects malformed authenticated responses instead of opening the dashboard', () => {
  assert.equal(typeof model.readAdminSession, 'function');
  const anonymous = { admin: null, csrfToken: null, needsSetup: true };
  assert.deepEqual(model.readAdminSession(anonymous), anonymous);
  const authenticated = { admin: { id: 'primary', name: 'Administrador', email: 'admin@example.invalid' }, csrfToken: 'in-memory', needsSetup: false };
  assert.deepEqual(model.readAdminSession(authenticated), authenticated);
  for (const invalid of [{}, { ...authenticated, csrfToken: null }, { ...authenticated, needsSetup: true }, { ...authenticated, admin: { id: 'primary' } }]) {
    assert.throws(() => model.readAdminSession(invalid), /sesión/i);
  }
});

test('editing helpers preserve centavos and format ISO expiry in the local timezone', () => {
  assert.equal(typeof model.dopInput, 'function');
  assert.equal(model.dopInput(29), '0.29');
  assert.equal(model.dopInput(1999), '19.99');
  assert.equal(model.dopInput(100000000), '1000000.00');
  assert.equal(model.localDateInput(null), '');
  const local = '2031-06-15T18:30';
  assert.equal(model.localDateInput(new Date(local).toISOString()), local);
  assert.match(model.formatDop(1999), /^RD\$\s*19[.,]99$/);
});

test('admin entry keeps accessible Spanish form contracts and never persists credentials in browser storage', async () => {
  const source = await readFile(new URL('../web/Admin.jsx', import.meta.url), 'utf8').catch(() => '');
  assert.ok(source.includes('Nombre del administrador'), 'setup form is present');
  for (const label of ['Correo electrónico', 'Contraseña', 'Confirmar contraseña', 'Crear administrador', 'Iniciar sesión', 'Nuevo artículo', 'Nuevo descuento', 'Cerrar sesión', 'Artículos', 'Descuentos', 'Código del artículo', 'Nombre del artículo', 'Precio (RD$)', 'Código de descuento', 'Fecha de vencimiento', 'Descuento activo']) assert.ok(source.includes(label), `Missing UI label: ${label}`);
  assert.doesNotMatch(source, /localStorage|sessionStorage/);
  assert.match(source, /id="admin-tab-products" role="tab" aria-label="Artículos"/);
  assert.match(source, /id="admin-tab-discounts" role="tab" aria-label="Descuentos"/);
  const entry = await readFile(new URL('../web/main.jsx', import.meta.url), 'utf8');
  assert.match(entry, /pathname\.startsWith\('\/admin'\)/);
  assert.match(entry, /<Admin\s*\/>/);
});
