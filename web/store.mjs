export const MAX_QUANTITY = 20;

export function checkoutAttempt(raw, payload, createId = () => crypto.randomUUID()) {
  const fingerprint = JSON.stringify(payload);
  try {
    const previous = JSON.parse(raw);
    if (previous?.fingerprint === fingerprint && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(previous.idempotencyKey)) return previous;
  } catch { /* Corrupted local storage must not block a new checkout. */ }
  return { fingerprint, idempotencyKey: createId() };
}

export function buildQuotePayload(cart, discountCode = '') {
  const code = typeof discountCode === 'string' ? discountCode.trim().toUpperCase() : '';
  if (discountCode && !/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code)) throw new Error('Usa un código de 3–32 letras, números, guiones o guiones bajos.');
  if (!Array.isArray(cart) || !cart.length || cart.length > 20) throw new Error('Revisa los artículos del carrito.');
  const items = cart.map(({ productId, quantity }) => ({ productId, quantity })).sort((a, b) => a.productId.localeCompare(b.productId));
  return { items, ...(code ? { discountCode: code } : {}) };
}

export function buildOrderPayload(customer, cart, products, discountCode = '') {
  const clean = Object.fromEntries(['name', 'email', 'address', 'city'].map(key => [key, typeof customer[key] === 'string' ? customer[key].trim() : '']));
  if (clean.name.length < 2 || clean.name.length > 100) throw new Error('Escribe tu nombre completo (2–100 caracteres).');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean.email) || clean.email.length > 254) throw new Error('Escribe un correo electrónico válido.');
  if (clean.address.length < 5 || clean.address.length > 300) throw new Error('Escribe una dirección de al menos 5 caracteres.');
  if (clean.city.length < 2 || clean.city.length > 100) throw new Error('Escribe la ciudad de entrega.');
  if (!Array.isArray(cart) || cart.length === 0) throw new Error('Tu carrito está vacío.');
  for (const item of cart) {
    const product = products.find(p => p.id === item.productId);
    if (item.quantity > MAX_QUANTITY) throw new Error('Máximo 20 unidades por producto en cada pedido de prueba.');
    if (!product || !Number.isSafeInteger(item.quantity) || item.quantity <= 0 || item.quantity > product.stock) throw new Error('El inventario cambió. Revisa las cantidades de tu carrito.');
  }
  return { customer: clean, ...buildQuotePayload(cart, discountCode) };
}

export function formatMoney(centavos) {
  return new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP', currencyDisplay: 'symbol', maximumFractionDigits: 2 }).format(centavos / 100);
}

export function selectProducts(products, query, category, sort) {
  const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const result = products.filter(p => (category === 'Todos' || p.category === category) && normalize(`${p.name} ${p.brand} ${p.category} ${p.description || ''}`).includes(normalize(query.trim())));
  if (sort === 'price-asc') result.sort((a, b) => a.price - b.price);
  if (sort === 'price-desc') result.sort((a, b) => b.price - a.price);
  if (sort === 'name') result.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  return result;
}

export function changeQuantity(cart, productId, quantity, products) {
  const clean = cart.filter(item => item.productId !== productId);
  const product = products.find(p => p.id === productId);
  if (!product || !Number.isSafeInteger(quantity) || quantity <= 0 || product.stock <= 0) return clean;
  return [...clean, { productId, quantity: Math.min(quantity, product.stock, MAX_QUANTITY) }];
}

export function cartTotal(cart, products) {
  return cart.reduce((sum, item) => sum + (products.find(p => p.id === item.productId)?.price || 0) * item.quantity, 0);
}

export function restoreCart(raw, products) {
  try {
    const entries = JSON.parse(raw);
    if (!Array.isArray(entries)) return [];
    const quantities = new Map();
    for (const entry of entries) {
      if (!entry || typeof entry.productId !== 'string' || !Number.isSafeInteger(entry.quantity) || entry.quantity <= 0) continue;
      const product = products.find(p => p.id === entry.productId);
      if (!product || !Number.isSafeInteger(product.stock) || product.stock <= 0) continue;
      quantities.set(product.id, Math.min(product.stock, MAX_QUANTITY, (quantities.get(product.id) || 0) + entry.quantity));
    }
    return [...quantities].map(([productId, quantity]) => ({ productId, quantity }));
  } catch { return []; }
}
