import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, Check, CheckCheck, CircuitBoard, Cpu, Headphones, LoaderCircle, Minus, Monitor, Package, Plus, RefreshCw, Search, ShieldCheck, ShoppingBag, Terminal, Trash2, Truck, X } from 'lucide-react';
import Dialog from './Dialog.jsx';
import './coupon.css';
import { requestJson, readOrder, readProducts, readCartQuote } from './api.mjs';
import { MAX_QUANTITY, buildOrderPayload, buildQuotePayload, cartTotal, changeQuantity, checkoutAttempt, formatMoney, restoreCart, selectProducts } from './store.mjs';

const STORAGE = { cart: 'nexus.cart.v1', attempt: 'nexus.checkout.v1', order: 'nexus.order.v1' };
const categories = ['Todos', 'Componentes', 'Periféricos', 'Monitores', 'Laptops'];
const categoryIcons = { Componentes: Cpu, Periféricos: Headphones, Monitores: Monitor, Laptops: CircuitBoard };
const storage = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); return true; } catch { return false; } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* In-memory checkout still works. */ } },
};
function savedOrder() {
  try {
    const value = JSON.parse(storage.get(STORAGE.order));
    return typeof value?.id === 'string' && value.id.length < 200 && typeof value?.trackingToken === 'string' && value.trackingToken.length < 500 ? value : null;
  } catch { return null; }
}
function savedCustomer() {
  try {
    const value = JSON.parse(JSON.parse(storage.get(STORAGE.attempt)).fingerprint).customer;
    return Object.fromEntries(['name', 'email', 'address', 'city'].map(k => [k, typeof value?.[k] === 'string' ? value[k].slice(0, 300) : '']));
  } catch { return { name: '', email: '', address: '', city: '' }; }
}

function ProductImage({ product, className = '', priority = false }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [product.image]);
  return failed ? <div className={`image-unavailable ${className}`}><Package size={36} /><span>Imagen no disponible</span></div>
    : <img className={className} src={product.image} alt={product.name} loading={priority ? 'eager' : 'lazy'} onError={() => setFailed(true)} />;
}

function ProductCard({ product, quantity, onDetail, onAdd, busy }) {
  const available = Math.min(product.stock, MAX_QUANTITY) > quantity;
  return <article className="product-card">
    <button className="product-visual" onClick={() => onDetail(product)} aria-label={`Ver detalles de ${product.name}`}>
      {product.badge && <span className="product-badge">{product.badge}</span>}
      <ProductImage product={product} />
      <span className="inspect-icon"><ArrowUpRight size={18} /></span>
    </button>
    <div className="product-info">
      <div className="product-meta"><span>{product.brand} / {product.category}</span><span className={`stock-dot ${product.stock ? '' : 'no-stock'}`} title={product.stock ? 'En inventario' : 'Agotado'} /></div>
      <h3><button className="text-button" onClick={() => onDetail(product)}>{product.name}</button></h3>
      <p className="product-specs">{product.specs.slice(0, 2).join(' · ')}</p>
      <div className="product-bottom"><div><span className="micro-label">PRECIO DEMO</span><strong>{formatMoney(product.price)}</strong></div>
        <button className="add-button" onClick={() => onAdd(product)} disabled={!available || busy} aria-label={available ? `Agregar ${product.name} al carrito` : `${product.name}: ${product.stock ? 'máximo en carrito' : 'agotado'}`}><Plus size={21} /></button>
      </div>
    </div>
  </article>;
}

function Quantity({ product, quantity, onChange, disabled }) {
  return <div className="quantity-control" aria-label={`Cantidad de ${product.name}`}>
    <button aria-label={`Reducir cantidad de ${product.name}`} disabled={disabled} onClick={() => onChange(quantity - 1)}><Minus size={15} /></button>
    <output aria-live="polite">{quantity}</output>
    <button aria-label={`Aumentar cantidad de ${product.name}`} disabled={disabled || quantity >= Math.min(product.stock, MAX_QUANTITY)} onClick={() => onChange(quantity + 1)}><Plus size={15} /></button>
  </div>;
}

export default function App() {
  const [products, setProducts] = useState([]);
  const [catalogState, setCatalogState] = useState('loading');
  const [catalogError, setCatalogError] = useState('');
  const [health, setHealth] = useState('checking');
  const [cart, setCart] = useState([]);
  const cartReady = useRef(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('Todos');
  const [sort, setSort] = useState('featured');
  const [modal, setModal] = useState(null);
  const [customer, setCustomer] = useState(savedCustomer);
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const attemptRef = useRef(storage.get(STORAGE.attempt));
  const [checkoutError, setCheckoutError] = useState('');
  const [discountInput, setDiscountInput] = useState('');
  const [discountQuote, setDiscountQuote] = useState(null);
  const [discountBusy, setDiscountBusy] = useState(false);
  const [discountError, setDiscountError] = useState('');
  const quoteRequest = useRef(0);
  const [order, setOrder] = useState(null);
  const [orderReference, setOrderReference] = useState(savedOrder);
  const [trackingError, setTrackingError] = useState('');
  const [tracking, setTracking] = useState(false);
  const [toast, setToast] = useState('');
  const [persistenceWarning, setPersistenceWarning] = useState(false);
  const polls = useRef(0);
  const trackingLock = useRef(false);
  const catalogRequest = useRef(0);

  const clearDiscount = useCallback(() => {
    quoteRequest.current += 1;
    setDiscountQuote(null);
    setDiscountError('');
    setDiscountBusy(false);
  }, []);

  const loadCatalog = useCallback(async () => {
    clearDiscount();
    const request = ++catalogRequest.current;
    setCatalogState('loading');
    setCatalogError('');
    try {
      const next = readProducts(await requestJson('/api/products'));
      if (request !== catalogRequest.current) return;
      setProducts(next);
      const initialLoad = !cartReady.current;
      const persistedCart = initialLoad ? storage.get(STORAGE.cart) : null;
      cartReady.current = true;
      setCart(current => restoreCart(initialLoad ? persistedCart : JSON.stringify(current), next));
      setCatalogState('ready');
    } catch (error) {
      if (request !== catalogRequest.current) return;
      setCatalogState('error');
      setCatalogError(error.message);
    }
  }, [clearDiscount]);
  const checkHealth = useCallback(async () => {
    setHealth('checking');
    try {
      const result = await requestJson('/api/health');
      setHealth(result.ok === true && result.mode === 'localstack' && ['dynamodb', 's3', 'sqs'].every(key => result.services?.[key] === 'ok') ? 'online' : 'degraded');
    } catch { setHealth('offline'); }
  }, []);
  useEffect(() => { loadCatalog(); checkHealth(); const timer = setInterval(checkHealth, 30000); return () => clearInterval(timer); }, [loadCatalog, checkHealth]);
  useEffect(() => {
    if (cartReady.current && !storage.set(STORAGE.cart, JSON.stringify(cart))) setPersistenceWarning(true);
  }, [cart]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), 3600); return () => clearTimeout(timer); }, [toast]);

  const invalidateAttempt = () => { attemptRef.current = null; storage.remove(STORAGE.attempt); setCheckoutError(''); };
  const updateQuantity = (productId, quantity) => {
    if (submitLock.current) return;
    clearDiscount();
    invalidateAttempt();
    setCart(current => changeQuantity(current, productId, quantity, products));
  };
  const addProduct = product => {
    if (submitLock.current) return;
    const current = cart.find(item => item.productId === product.id)?.quantity || 0;
    if (current >= Math.min(product.stock, MAX_QUANTITY)) return;
    updateQuantity(product.id, current + 1);
    setToast(`${product.name} agregado al carrito.`);
  };
  const count = cart.reduce((sum, item) => sum + item.quantity, 0);
  const cartKey = JSON.stringify(cart.map(({ productId, quantity }) => ({ productId, quantity })).sort((a, b) => a.productId.localeCompare(b.productId)));
  const activeDiscount = discountQuote?.cartKey === cartKey ? discountQuote : null;
  const subtotal = activeDiscount?.subtotal ?? cartTotal(cart, products);
  const total = activeDiscount?.total ?? subtotal;
  const discountUnapplied = Boolean(discountInput.trim() && !activeDiscount);

  const applyDiscount = async () => {
    if (submitLock.current || discountBusy || !cart.length) return;
    const request = ++quoteRequest.current;
    setDiscountError('');
    setDiscountQuote(null);
    setDiscountBusy(true);
    try {
      const payload = buildQuotePayload(cart, discountInput);
      if (!payload.discountCode) throw new Error('Escribe el código de descuento que deseas aplicar.');
      const quote = readCartQuote(await requestJson('/api/cart/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }));
      if (request !== quoteRequest.current) return;
      if (quote.discountCode !== payload.discountCode || JSON.stringify(quote.items.map(({ productId, quantity }) => ({ productId, quantity })).sort((a, b) => a.productId.localeCompare(b.productId))) !== cartKey) throw new Error('La cotización no corresponde a este carrito. Vuelve a aplicar el código.');
      setDiscountQuote({ ...quote, cartKey });
      setDiscountInput(quote.discountCode);
      invalidateAttempt();
    } catch (error) {
      if (request === quoteRequest.current) setDiscountError(error.message);
    } finally {
      if (request === quoteRequest.current) setDiscountBusy(false);
    }
  };
  const filtered = useMemo(() => selectProducts(products, query, category, sort), [products, query, category, sort]);
  const featured = products.find(p => p.category === 'Componentes' && p.stock > 0) || products[0];
  const healthText = { checking: 'Verificando laboratorio', online: 'LocalStack conectado', degraded: 'Servicios con incidencias', offline: 'Laboratorio sin conexión' }[health];

  const refreshOrder = useCallback(async (reference, quiet = false) => {
    if (!reference || trackingLock.current) return;
    trackingLock.current = true;
    setTracking(true);
    if (!quiet) setTrackingError('');
    try {
      const next = readOrder(await requestJson(`/api/orders/${encodeURIComponent(reference.id)}?token=${encodeURIComponent(reference.trackingToken)}`));
      if (next.id !== reference.id) throw new Error('La respuesta no corresponde a este pedido.');
      setOrder(next);
      setTrackingError('');
    } catch (error) { setTrackingError(error.message); }
    finally { setTracking(false); trackingLock.current = false; }
  }, []);
  useEffect(() => {
    if (modal?.type !== 'order' || !order || order.status === 'confirmed' || polls.current >= 8 || trackingError) return;
    const timer = setTimeout(() => { polls.current += 1; refreshOrder({ id: order.id, trackingToken: order.trackingToken }, true); }, 1800);
    return () => clearTimeout(timer);
  }, [order, modal?.type, trackingError, refreshOrder]);

  const submitOrder = async event => {
    event.preventDefault();
    if (submitLock.current) return;
    setCheckoutError('');
    if (discountBusy || discountUnapplied) { setCheckoutError('Aplica o retira el código de descuento antes de confirmar.'); return; }
    let payload;
    try { payload = buildOrderPayload(customer, cart, products, activeDiscount?.discountCode || ''); }
    catch (error) { setCheckoutError(error.message); return; }
    submitLock.current = true;
    setSubmitting(true);
    try {
      const attempt = checkoutAttempt(attemptRef.current, payload);
      attemptRef.current = JSON.stringify(attempt);
      if (!storage.set(STORAGE.attempt, attemptRef.current)) setPersistenceWarning(true);
      const result = readOrder(await requestJson('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, idempotencyKey: attempt.idempotencyKey }) }));
      const reference = { id: result.id, trackingToken: result.trackingToken };
      setOrder(result);
      setOrderReference(reference);
      storage.set(STORAGE.order, JSON.stringify(reference));
      setCart([]);
      setDiscountInput('');
      attemptRef.current = null;
      storage.remove(STORAGE.attempt);
      polls.current = 0;
      setTrackingError('');
      setModal({ type: 'order' });
      // A received order is not a payment. Only the API can advance its status.
      loadCatalog();
    } catch (error) { setCheckoutError(`${error.message} Si no recibiste respuesta, reintenta sin cambiar los datos: conservaremos la misma solicitud.`); }
    finally { submitLock.current = false; setSubmitting(false); }
  };
  const openTracking = () => {
    polls.current = 0;
    setTrackingError('');
    setModal({ type: 'order' });
    refreshOrder(orderReference);
  };

  const discountControls = <div className="discount-box">
    <label htmlFor="cart-discount-code">Código de descuento</label>
    <div className="discount-input-row"><input id="cart-discount-code" value={discountInput} maxLength={32} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="Ej. NEXUS10" disabled={submitting} onChange={event => { clearDiscount(); invalidateAttempt(); setDiscountInput(event.target.value.toUpperCase()); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyDiscount(); } }} aria-describedby="discount-help" /><button className="button secondary" type="button" disabled={submitting || discountBusy || !discountInput.trim()} onClick={applyDiscount}>{discountBusy ? <LoaderCircle className="spin" size={15} /> : 'Aplicar código'}</button></div>
    <p className="fine-print" id="discount-help">{activeDiscount ? 'Validado por el servidor. Se comprobará otra vez al confirmar.' : discountUnapplied ? 'Aplica el código o borra el campo para continuar sin descuento.' : 'Un código por pedido. Los descuentos no se acumulan.'}</p>
    {activeDiscount && <div className="discount-success" role="status"><span><Check size={15} /> {activeDiscount.discountCode} aplicado</span><button className="text-button" type="button" disabled={submitting} onClick={() => { clearDiscount(); invalidateAttempt(); setDiscountInput(''); }}>Retirar descuento</button></div>}
    {discountError && <p className="inline-error" role="alert">{discountError}</p>}
  </div>;

  return <>
    <a className="skip-link" href="#catalogo">Saltar al catálogo</a>
    <div className="demo-banner"><span className="demo-led" /><span>Laboratorio local · Sin cobros reales</span><span className="banner-note">HARDWARE FICTICIO. EXPERIENCIA REAL.</span></div>
    <header className="site-header" id="inicio"><div className="header-inner">
      <a className="wordmark" href="#inicio" aria-label="NEXUS inicio"><CircuitBoard aria-hidden="true" size={30} strokeWidth={1.7} /><span>NEXUS<span className="wordmark-period">®</span></span></a>
      <nav aria-label="Principal"><a className="nav-active" href="#catalogo">Explorar hardware</a><a href="#como-funciona">El laboratorio <ArrowUpRight size={13} /></a><a href="/admin">Admin</a></nav>
      <div className="header-actions"><button className={`health-pill ${health}`} onClick={checkHealth} disabled={health === 'checking'} aria-label={`${healthText}. Volver a comprobar estado`}><span />{healthText}</button>
        <button className="cart-trigger" onClick={() => setModal({ type: 'cart' })} aria-label={`Abrir carrito, ${count} ${count === 1 ? 'producto' : 'productos'}`}><ShoppingBag size={19} /><span>Carrito</span><b>{count}</b></button>
      </div>
    </div></header>
    <main>
      <section className="hero shell" aria-labelledby="hero-title"><div className="hero-copy">
        <div className="eyebrow"><span className="accent-line" />HARDWARE SIN LÍMITES / NEXUS LAB</div>
        <h1 id="hero-title">Tu próximo<br />nivel empieza<br /><span>aquí.</span><span className="headline-cross" aria-hidden="true">+</span></h1>
        <p>Elige las piezas. Define tu juego.<br />Construye un setup que se sienta tuyo.</p>
        <a className="button primary hero-cta" href="#catalogo">Explorar el catálogo <ArrowDown size={18} /></a>
        <div className="hero-footnote"><span>01 — EXPLORA</span><span>02 — CONFIGURA</span><span>03 — EVOLUCIONA</span></div>
      </div>
      <div className="hero-stage"><div className="stage-top"><span><span className="tiny-cross">+</span> ENGINEERED FOR YOUR NEXT MOVE</span><span>N / X</span></div>
        <div className="stage-rings" aria-hidden="true" /><span className="stage-coordinate" aria-hidden="true">NEXUS / HARDWARE LAB</span>
        {featured && catalogState === 'ready' ? <button className="hero-product" aria-label={`Explorar ${featured.name}`} onClick={() => setModal({ type: 'product', product: featured })}><ProductImage product={featured} priority /><span className="hero-image-cue">INSPECCIONAR <ArrowUpRight size={18} /></span></button> : <div className="hero-loading"><CircuitBoard size={100} strokeWidth={0.7} /><span>{catalogState === 'error' ? 'CATÁLOGO NO DISPONIBLE' : 'CARGANDO HARDWARE…'}</span></div>}
        <div className="stage-bottom"><div><span className="micro-label">{featured && catalogState === 'ready' ? `${featured.brand} / ${featured.category}` : 'NEXUS / DEMO LOCAL'}</span><strong>{featured && catalogState === 'ready' ? featured.name : 'El siguiente nivel te espera.'}</strong></div><span className="demo-tag">EDICIÓN DEMO</span></div>
      </div></section>
      <div className="manifesto-strip"><div className="shell"><span><CircuitBoard size={18} /> TU SETUP. TUS REGLAS.</span><span>COMPONENTES <i /> PERIFÉRICOS <i /> MONITORES <i /> LAPTOPS</span><ArrowDown size={18} /></div></div>
      <section className="catalog shell" id="catalogo" aria-labelledby="catalog-title">
        <div className="section-heading"><div><div className="eyebrow">ELIGE TU VENTAJA</div><h2 id="catalog-title">Equipa tu siguiente jugada<span>.</span></h2></div><span className="catalog-index">[ CATÁLOGO / 01 ]</span></div>
        <div className="catalog-toolbar"><div className="category-list" aria-label="Filtrar por categoría">{categories.map(item => { const Icon = categoryIcons[item]; return <button key={item} className={`category-pill ${category === item ? 'active' : ''}`} aria-pressed={category === item} onClick={() => setCategory(item)}>{Icon && <Icon size={15} />}{item}</button>; })}</div>
          <label className="search-field"><Search size={18} /><span className="sr-only">Buscar productos</span><input type="search" placeholder="Busca tu próximo upgrade" value={query} onChange={event => setQuery(event.target.value)} />{query && <button aria-label="Limpiar búsqueda" onClick={() => setQuery('')}><X size={16} /></button>}</label>
        </div>
        <div className="results-toolbar"><span aria-live="polite">{catalogState === 'ready' ? <><b>{filtered.length}</b> {filtered.length === 1 ? 'producto' : 'productos'}<span className="results-note"> / Precios y especificaciones ficticios</span></> : catalogState === 'error' ? 'Catálogo no disponible' : 'Conectando con el catálogo local…'}</span><label className="sort-label">Ordenar por <select aria-label="Ordenar productos" value={sort} onChange={event => setSort(event.target.value)}><option value="featured">Destacados</option><option value="price-asc">Menor precio</option><option value="price-desc">Mayor precio</option><option value="name">Nombre A–Z</option></select></label></div>
        {catalogState === 'loading' && <div className="product-grid skeleton-grid" aria-label="Cargando productos" aria-busy="true">{[0, 1, 2, 3].map(n => <div className="skeleton-card" key={n}><div /><span /><span /></div>)}</div>}
        {catalogState === 'error' && <div className="empty-state" role="alert"><Terminal size={34} /><h3>No pudimos cargar el catálogo.</h3><p>{catalogError}</p><button className="button primary" onClick={loadCatalog}><RefreshCw size={17} /> Reintentar conexión</button></div>}
        {catalogState === 'ready' && (filtered.length ? <div className="product-grid">{filtered.map(product => <ProductCard key={product.id} product={product} quantity={cart.find(i => i.productId === product.id)?.quantity || 0} onDetail={product => setModal({ type: 'product', product })} onAdd={addProduct} busy={submitting} />)}</div> : <div className="empty-state"><Search size={35} /><h3>No encontramos ese upgrade.</h3><p>Prueba otra búsqueda o explora todas las categorías.</p><button className="button secondary" onClick={() => { setQuery(''); setCategory('Todos'); }}>Ver todo el catálogo <ArrowRight size={17} /></button></div>)}
      </section>
      <section className="lab-section shell" id="como-funciona" aria-labelledby="lab-title"><div className="lab-intro"><div className="eyebrow"><Terminal size={15} /> DENTRO DEL LABORATORIO</div><h2 id="lab-title">Hardware imaginario.<br /><span>Una experiencia completa.</span></h2><p>Explora, arma tu carrito y sigue un pedido de prueba. Este entorno local no realiza cobros ni envíos.</p></div><div className="lab-notes"><div><ShieldCheck size={20} /><p><strong>Sin tarjetas. Sin cobros.</strong><span>Solo datos de envío de prueba para recorrer el flujo.</span></p></div><div><Package size={20} /><p><strong>Del carrito al seguimiento.</strong><span>Consulta el estado que devuelve el laboratorio.</span></p></div><div><CircuitBoard size={20} /><p><strong>Catálogo de demostración.</strong><span>Marcas, precios y especificaciones son ficticios.</span></p></div></div></section>
    </main>
    <footer className="site-footer shell"><a className="wordmark footer-brand" href="#inicio"><CircuitBoard size={24} /><span>NEXUS</span></a><span>HECHO PARA EL SIGUIENTE NIVEL.</span><div>{orderReference && <button className="text-button tracking-link" onClick={openTracking}>Ver último pedido <ArrowUpRight size={14} /></button>}<a className="text-button admin-entry" href="/admin">Administración <ArrowUpRight size={14} /></a><span>DEMO LOCAL / RD</span></div></footer>
    {toast && <div className="toast" role="status"><Check size={18} /><span>{toast}</span><button onClick={() => { setToast(''); setModal({ type: 'cart' }); }}>Ver carrito <ArrowRight size={15} /></button></div>}
    <Dialog open={Boolean(modal)} viewKey={modal?.type} drawer={modal?.type !== 'product'} titleId="panel-title" onClose={() => setModal(null)}>
      {modal?.type === 'product' && <div className="detail-layout"><div className="detail-visual"><ProductImage product={modal.product} priority /><span className="demo-tag">PRODUCTO FICTICIO / DEMO</span></div><div className="detail-copy"><div className="eyebrow">{modal.product.brand} / {modal.product.category}</div><h2 id="panel-title" tabIndex={-1} data-autofocus>{modal.product.name}</h2><p>{modal.product.description}</p><div className="detail-price"><span className="micro-label">PRECIO DEMO · RD$</span><strong>{formatMoney(modal.product.price)}</strong></div><h3>Especificaciones de demostración</h3><ul className="spec-list">{modal.product.specs.map((spec, i) => <li key={i}><Check size={15} />{spec}</li>)}</ul><p className="stock-label"><span className={`stock-dot ${modal.product.stock ? '' : 'no-stock'}`} />{modal.product.stock ? `${modal.product.stock} unidades en inventario de prueba` : 'Agotado en este laboratorio'}</p><button className="button primary full-width" onClick={() => addProduct(modal.product)} disabled={submitting || (cart.find(i => i.productId === modal.product.id)?.quantity || 0) >= Math.min(modal.product.stock, MAX_QUANTITY)}>Agregar al carrito <ShoppingBag size={18} /></button><button className="button text full-width" onClick={() => setModal({ type: 'cart' })}>Ver carrito ({count}) <ArrowRight size={16} /></button><p className="fine-print">Precios, marcas y especificaciones ficticios. Sin compra real.</p></div></div>}
      {modal?.type === 'cart' && <div className="drawer-content"><div className="drawer-heading"><div className="eyebrow">TU PRÓXIMO SETUP</div><h2 id="panel-title" tabIndex={-1} data-autofocus>Tu carrito<span className="heading-count">{count}</span></h2><p>{count ? 'Buenas piezas. Un gran comienzo.' : 'Tu siguiente nivel empieza con una pieza.'}</p></div>
        {cart.length ? <><div className="cart-items">{cart.map(item => { const product = products.find(p => p.id === item.productId); if (!product) return null; return <article className="cart-item" key={item.productId}><div className="cart-item-image"><ProductImage product={product} /></div><div className="cart-item-content"><span className="micro-label">{product.brand}</span><h3>{product.name}</h3><strong>{formatMoney((activeDiscount?.items.find(line => line.productId === product.id)?.unitPrice ?? product.price) * item.quantity)}</strong><div className="cart-item-controls"><Quantity product={product} quantity={item.quantity} disabled={submitting} onChange={quantity => updateQuantity(product.id, quantity)} /><button className="remove-button" disabled={submitting} onClick={() => updateQuantity(product.id, 0)} aria-label={`Eliminar ${product.name} del carrito`}><Trash2 size={16} /></button></div></div></article>; })}</div>{discountControls}<div className="cart-summary"><div><span>Subtotal de demostración</span><strong>{formatMoney(subtotal)}</strong></div>{activeDiscount && <div className="discount-total"><span>Descuento {activeDiscount.discountCode}</span><strong>−{formatMoney(activeDiscount.discount)}</strong></div>}<div><span>Envío</span><span>No se realizará</span></div><div className="summary-total"><span>Total demo</span><strong>{formatMoney(total)}</strong></div><button className="button primary full-width" onClick={() => { setCheckoutError(''); setModal({ type: 'checkout' }); }} disabled={submitting || discountBusy || discountUnapplied || catalogState !== 'ready'}>Continuar con pedido de prueba <ArrowRight size={18} /></button><p className="fine-print"><ShieldCheck size={14} /> Sin cobros reales. No necesitas tarjeta.</p></div></> : <div className="cart-empty"><ShoppingBag size={60} strokeWidth={1} /><h3>Espacio para algo mejor.</h3><p>Explora el catálogo y encuentra las piezas de tu próximo setup.</p><button className="button primary" onClick={() => setModal(null)}>Explorar hardware <ArrowRight size={17} /></button></div>}
        {persistenceWarning && <p className="inline-warning" role="status">El navegador no permite guardar datos locales. Mantén esta pestaña abierta para conservar el carrito y los reintentos.</p>}
      </div>}
      {modal?.type === 'checkout' && <div className="drawer-content checkout-content"><button className="back-link" onClick={() => setModal({ type: 'cart' })} disabled={submitting}><ArrowLeft size={16} /> Volver al carrito</button><div className="drawer-heading"><div className="eyebrow">ÚLTIMO PASO / DEMOSTRACIÓN</div><h2 id="panel-title" tabIndex={-1} data-autofocus>Preparemos tu pedido<span>.</span></h2><p>Usa datos ficticios. No se realizará ningún envío.</p></div><form onSubmit={submitOrder}><fieldset disabled={submitting}><legend className="sr-only">Datos de envío de prueba</legend><label>Nombre completo<input name="name" autoComplete="name" required minLength={2} maxLength={100} value={customer.name} placeholder="Tu nombre de prueba" onChange={event => { invalidateAttempt(); setCustomer({ ...customer, name: event.target.value }); }} /></label><label>Correo electrónico<input name="email" type="email" autoComplete="email" required maxLength={254} value={customer.email} placeholder="nombre@example.com" onChange={event => { invalidateAttempt(); setCustomer({ ...customer, email: event.target.value }); }} /></label><label>Dirección de prueba<input name="address" autoComplete="street-address" required minLength={5} maxLength={300} value={customer.address} placeholder="Calle, número y sector" onChange={event => { invalidateAttempt(); setCustomer({ ...customer, address: event.target.value }); }} /></label><label>Ciudad<input name="city" autoComplete="address-level2" required minLength={2} maxLength={100} value={customer.city} placeholder="Santo Domingo" onChange={event => { invalidateAttempt(); setCustomer({ ...customer, city: event.target.value }); }} /></label></fieldset><div className="checkout-recap"><span>{count} {count === 1 ? 'producto' : 'productos'} · Total demo</span><strong>{formatMoney(total)}</strong></div><div className="checkout-discount">{activeDiscount && <p>Descuento {activeDiscount.discountCode}: −{formatMoney(activeDiscount.discount)} · Subtotal {formatMoney(subtotal)}</p>}</div><div className="checkout-notice"><ShieldCheck size={20} /><p><strong>Esto es un pedido de prueba.</strong><span>No se procesan pagos, no se guardan tarjetas y no se envían productos.</span></p></div>{checkoutError && <div className="inline-error" role="alert">{checkoutError}</div>}{persistenceWarning && <p className="inline-warning">No cierres esta pestaña: el navegador no permite guardar el reintento.</p>}<button type="submit" className="button primary full-width" disabled={submitting || discountBusy || discountUnapplied || !cart.length}>{submitting ? <><LoaderCircle className="spin" size={18} /> Enviando pedido…</> : <>Confirmar pedido de prueba <ArrowRight size={18} /></>}</button><p className="fine-print">Si hay un error de conexión, puedes reintentar la misma solicitud sin duplicarla.</p></form></div>}
      {modal?.type === 'order' && <div className="drawer-content order-content"><div className={`order-symbol ${order?.status === 'confirmed' ? 'confirmed' : ''}`}>{order?.status === 'confirmed' ? <CheckCheck size={35} /> : <Package size={35} />}</div><div className="eyebrow">SEGUIMIENTO DEL LABORATORIO</div><h2 id="panel-title" tabIndex={-1} data-autofocus>{order ? order.status === 'confirmed' ? 'Tu pedido está confirmado.' : 'Recibimos tu pedido.' : 'Consultando tu pedido.'}</h2><p className="order-intro">{order ? 'Pedido de demostración. No se ha realizado ningún cobro ni se enviarán productos.' : 'Estamos consultando el estado real en la API local.'}</p>{order && <><div className="order-id"><span className="micro-label">IDENTIFICADOR DEL PEDIDO</span><strong>{order.id}</strong></div><ol className="order-steps">{[['received', 'Recibido'], ['processing', 'Procesando'], ['confirmed', 'Confirmado']].map(([status, label], i) => { const reached = ['received', 'processing', 'confirmed'].indexOf(order.status) >= i; return <li key={status} className={reached ? 'reached' : ''}><span>{reached ? <Check size={15} /> : i + 1}</span>{label}</li>; })}</ol><div className="order-lines">{order.items.map((item, i) => <div key={`${item.productId}-${i}`}><span>{item.quantity} × {item.name}</span><strong>{formatMoney(item.unitPrice * item.quantity)}</strong></div>)}</div>{order.discountCode && <div className="discount-total order-discount"><span>Descuento {order.discountCode}</span><strong>−{formatMoney(order.discount)}</strong></div>}<div className="summary-total"><span>Total de prueba</span><strong>{formatMoney(order.total)}</strong></div><p className="fine-print">Registrado: {new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(order.createdAt))}</p></>}{trackingError && <div className="inline-error" role="alert">{trackingError}</div>}{order?.status !== 'confirmed' && <p className="fine-print">{tracking ? 'Consultando el estado…' : polls.current >= 8 ? 'El laboratorio sigue procesando el pedido. Puedes actualizar el estado manualmente.' : 'El estado se actualiza desde la API; no representa un pago.'}</p>}<button className="button secondary full-width" onClick={() => { polls.current = 0; refreshOrder(orderReference); }} disabled={tracking || !orderReference}><RefreshCw size={17} className={tracking ? 'spin' : ''} /> {tracking ? 'Consultando…' : 'Actualizar estado'}</button><button className="button primary full-width" onClick={() => setModal(null)}>Seguir explorando <ArrowRight size={18} /></button></div>}
    </Dialog>
  </>;
}
