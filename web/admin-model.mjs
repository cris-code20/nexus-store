export function dopInput(cents) {
  const integer = BigInt(cents);
  return `${integer / 100n}.${String(integer % 100n).padStart(2, '0')}`;
}

export function formatDop(cents) {
  return `RD$ ${new Intl.NumberFormat('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100)}`;
}

export function localDateInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseDop(input, { allowZero = false } = {}) {
  const text = String(input).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new Error('El monto debe tener hasta dos decimales, sin comas.');
  const [units, fraction = ''] = text.split('.');
  const cents = BigInt(units) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (cents < (allowZero ? 0n : 1n) || cents > 100000000n) throw new Error('El monto está fuera del rango permitido.');
  return Number(cents);
}

export const categories = ['Componentes', 'Periféricos', 'Monitores', 'Laptops'];

function text(value, label, min, max) {
  const result = String(value ?? '').trim();
  if (result.length < min || result.length > max) throw new Error(`${label}: usa entre ${min} y ${max} caracteres.`);
  return result;
}

function integer(value, label, min, max) {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
    throw new Error(`${label}: ingresa un entero entre ${min} y ${max}.`);
  }
  return Number(value);
}

export function productPayload(form, original = null) {
  const id = original?.id ?? String(form.id).trim();
  if (!/^[a-z0-9-]{1,60}$/.test(id)) throw new Error('El código del artículo debe usar minúsculas, números o guiones (1–60).');
  if (!categories.includes(form.category)) throw new Error('Selecciona una categoría válida.');
  const specs = String(form.specs).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (specs.length < 1 || specs.length > 8 || specs.some(spec => spec.length > 120)) throw new Error('Especificaciones: escribe entre 1 y 8 líneas de hasta 120 caracteres.');
  const values = {
    name: text(form.name, 'Nombre', 2, 120), brand: text(form.brand, 'Marca', 2, 60), category: form.category,
    description: text(form.description, 'Descripción', 2, 1000), price: parseDop(form.price),
    stock: integer(form.stock, 'Inventario', 0, 100000), specs,
  };
  if (!original) return { id, ...values };
  const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(original[key])));
  if ('stock' in changes) changes.expectedStock = original.stock;
  return changes;
}

export function discountPayload(form, original = null, now = Date.now()) {
  const code = original?.code ?? String(form.code).trim();
  if (!/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code)) throw new Error('El código de descuento debe tener 3–32 caracteres: mayúsculas, números, guiones o guiones bajos.');
  if (!['percent', 'fixed'].includes(form.type)) throw new Error('Selecciona un tipo de descuento válido.');
  let expiresAt = null;
  if (form.expiresAt) {
    const date = new Date(form.expiresAt);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= now) throw new Error('La fecha de vencimiento debe ser válida y futura (hora local).');
    expiresAt = date.toISOString();
  }
  const config = {
    type: form.type,
    value: form.type === 'percent' ? integer(form.value, 'Porcentaje', 1, 100) : parseDop(form.value),
    active: Boolean(form.active), minSubtotal: parseDop(form.minSubtotal, { allowZero: true }),
    maxUses: String(form.maxUses).trim() === '' ? null : integer(form.maxUses, 'Límite de usos', 1, 1000000), expiresAt,
  };
  return original ? config : { code, ...config };
}

export function readAdminSession(data) {
  const anonymous = data?.admin === null && data?.csrfToken === null;
  const authenticated = data?.admin?.id === 'primary' && typeof data.admin.name === 'string' && typeof data.admin.email === 'string' && typeof data.csrfToken === 'string' && data.csrfToken.length > 0 && data.needsSetup === false;
  if (typeof data?.needsSetup !== 'boolean' || (!anonymous && !authenticated)) throw new Error('La respuesta de sesión no es válida. Vuelve a intentar.');
  return { admin: data.admin, csrfToken: data.csrfToken, needsSetup: data.needsSetup };
}

export function credentialsPayload(form, setup) {
  const email = String(form.email).trim();
  const password = String(form.password);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Ingresa un correo electrónico válido.');
  if (password.length < 12 || password.length > 128) throw new Error('La contraseña debe tener entre 12 y 128 caracteres.');
  if (!setup) return { email, password };
  if (password !== form.confirm) throw new Error('Las contraseñas no coinciden.');
  return { name: text(form.name, 'Nombre del administrador', 2, 120), email, password };
}

export async function adminRequest(path, { method = 'GET', body, csrfToken, fetchImpl = fetch, signal } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && !['/setup', '/login'].includes(path)) {
    if (!csrfToken) throw Object.assign(new Error('La sesión no es válida. Inicia sesión de nuevo.'), { status: 401 });
    headers['X-CSRF-Token'] = csrfToken;
  }
  let response;
  try {
    response = await fetchImpl(`/api/admin${path}`, { method, credentials: 'same-origin', cache: 'no-store', headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: signal ?? AbortSignal.timeout(15000) });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('No pudimos confirmar la solicitud. Revisa la conexión y actualiza los datos antes de reintentar.');
  }
  let data;
  try { data = await response.json(); } catch { /* Proxy failures may return HTML. Keep the HTTP status. */ }
  if (!response.ok) {
    const fallback = response.status === 503 ? 'El servicio no está disponible. No se confirmó la operación.' : `No se completó la solicitud (HTTP ${response.status}).`;
    throw Object.assign(new Error(typeof data?.error === 'string' ? data.error : fallback), { status: response.status });
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('La API devolvió una respuesta no válida. Actualiza antes de reintentar.');
  return data;
}
