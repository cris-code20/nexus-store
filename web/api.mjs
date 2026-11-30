export function readOrder(body) {
  const order = body?.order;
  if (!order || typeof order.id !== 'string' || !order.id || !['received', 'processing', 'confirmed'].includes(order.status) || typeof order.trackingToken !== 'string' || !order.trackingToken || !Number.isSafeInteger(order.total) || order.total < 0 || order.currency !== 'DOP' || !Number.isFinite(Date.parse(order.createdAt)) || !Array.isArray(order.items) || !order.items.length || order.items.some(i => !i || typeof i.productId !== 'string' || typeof i.name !== 'string' || !Number.isSafeInteger(i.quantity) || i.quantity <= 0 || !Number.isSafeInteger(i.unitPrice) || i.unitPrice < 0)) throw new Error('La API devolvió un pedido no válido. No se confirmó ningún resultado. Reintenta con los mismos datos.');
  return order;
}

export function readProducts(body) {
  const products = body?.products;
  const categories = ['Componentes', 'Periféricos', 'Monitores', 'Laptops'];
  if (!Array.isArray(products) || products.some(p => !p || typeof p.id !== 'string' || !p.id || typeof p.name !== 'string' || typeof p.brand !== 'string' || typeof p.description !== 'string' || !categories.includes(p.category) || !Number.isSafeInteger(p.price) || p.price < 0 || !Number.isSafeInteger(p.stock) || p.stock < 0 || typeof p.image !== 'string' || !/^\/api\/images\/[a-zA-Z0-9_-]+\.svg$/.test(p.image) || !Array.isArray(p.specs) || p.specs.some(s => typeof s !== 'string')) || new Set(products.map(p => p.id)).size !== products.length) throw new Error('La API devolvió un catálogo no válido. Vuelve a intentar.');
  return products;
}

export function readCartQuote(body) {
  const quote = body;
  const centavos = n => Number.isSafeInteger(n) && n >= 0;
  if (!quote || quote.currency !== 'DOP' || !centavos(quote.subtotal) || !centavos(quote.discount) || !centavos(quote.total) || quote.discount > quote.subtotal || quote.total !== quote.subtotal - quote.discount || !(quote.discountCode === null || (typeof quote.discountCode === 'string' && /^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(quote.discountCode))) || !Array.isArray(quote.items) || !quote.items.length || quote.items.length > 20 || quote.items.some(i => !i || typeof i.productId !== 'string' || typeof i.name !== 'string' || !Number.isSafeInteger(i.quantity) || i.quantity < 1 || i.quantity > 20 || !centavos(i.unitPrice)) || new Set(quote.items.map(i => i.productId)).size !== quote.items.length || quote.items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0) !== quote.subtotal) throw new Error('La cotización del servidor no es válida. Vuelve a aplicar el código.');
  return quote;
}

export async function requestJson(url, options = {}, fetcher = fetch) {
  let response;
  try {
    response = await fetcher(url, { ...options, headers: { Accept: 'application/json', ...options.headers }, signal: options.signal || AbortSignal.timeout(12000) });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('No pudimos contactar el laboratorio. Revisa la conexión y vuelve a intentar.');
  }
  let body;
  try { body = await response.json(); } catch { /* Proxy errors can return HTML. */ }
  if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `No pudimos completar la solicitud (HTTP ${response.status}). Vuelve a intentar.`);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('La API devolvió una respuesta no válida. Vuelve a intentar.');
  return body;
}
