import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Box, Check, ChevronRight, Layers3, LoaderCircle, LogOut, Package, Pencil, Plus, RefreshCw, Search, ShieldCheck, Tag } from 'lucide-react';
import Dialog from './Dialog.jsx';
import { readProducts } from './api.mjs';
import { adminRequest, categories, credentialsPayload, discountPayload, dopInput, formatDop, localDateInput, productPayload, readAdminSession } from './admin-model.mjs';
import './admin.css';

function Notice({ kind = 'error', children }) {
  if (!children) return null;
  return <div className={`admin-notice admin-notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{kind === 'success' && <Check size={17} aria-hidden="true" />}<span>{children}</span></div>;
}

function Field({ id, label, help, wide = false, children }) {
  return <div className={`admin-field${wide ? ' admin-field-wide' : ''}`}><label htmlFor={id}>{label}</label>{children}{help && <p id={`${id}-help`} className="admin-help">{help}</p>}</div>;
}

function Busy({ children = 'Consultando el laboratorio…' }) {
  return <div className="admin-loading" role="status"><LoaderCircle size={24} className="admin-spinner" aria-hidden="true" /><span>{children}</span></div>;
}

function AuthForm({ setup, onAuthenticated }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const change = event => setForm(current => ({ ...current, [event.target.name]: event.target.value }));
  async function submit(event) {
    event.preventDefault();
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const body = credentialsPayload(form, setup);
      const session = readAdminSession(await adminRequest(setup ? '/setup' : '/login', { method: 'POST', body }));
      if (!session.admin) throw new Error('El servidor no confirmó el inicio de sesión. Vuelve a intentar.');
      onAuthenticated(session);
    } catch (failure) {
      setError(failure.status === 401 ? 'Correo o contraseña incorrectos. Revisa tus credenciales.' : failure.message);
      setForm(current => ({ ...current, password: '', confirm: '' }));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return <section className="admin-auth-card" aria-labelledby="admin-auth-title">
    <div className="admin-auth-icon"><ShieldCheck size={27} aria-hidden="true" /></div>
    <p className="admin-eyebrow">{setup ? 'CONFIGURACIÓN INICIAL' : 'ACCESO RESTRINGIDO'}</p>
    <h1 id="admin-auth-title">{setup ? 'Crea el administrador de este laboratorio local' : 'Tu centro de control.'}</h1>
    <p className="admin-auth-description">{setup ? 'Elige tus propias credenciales. Esta configuración se realiza una sola vez; no existe una contraseña de demostración.' : 'Inicia sesión para gestionar el catálogo y los descuentos de NEXUS.'}</p>
    <form onSubmit={submit} className="admin-form" aria-busy={busy}>
      <fieldset disabled={busy} className="admin-fieldset">
        {setup && <Field id="admin-name" label="Nombre del administrador"><input id="admin-name" name="name" autoComplete="name" minLength={2} maxLength={120} value={form.name} onChange={change} required autoFocus /></Field>}
        <Field id="admin-email" label="Correo electrónico"><input id="admin-email" name="email" type="email" autoComplete="username" maxLength={254} value={form.email} onChange={change} required autoFocus={!setup} /></Field>
        <Field id="admin-password" label="Contraseña" help={setup ? 'Entre 12 y 128 caracteres. Usa una contraseña única.' : undefined}><input id="admin-password" name="password" type="password" autoComplete={setup ? 'new-password' : 'current-password'} minLength={12} maxLength={128} value={form.password} onChange={change} aria-describedby={setup ? 'admin-password-help' : undefined} required /></Field>
        {setup && <Field id="admin-confirm" label="Confirmar contraseña"><input id="admin-confirm" name="confirm" type="password" autoComplete="new-password" minLength={12} maxLength={128} value={form.confirm} onChange={change} required /></Field>}
      </fieldset>
      <Notice>{error}</Notice>
      <button type="submit" className="admin-button admin-button-primary admin-auth-submit" disabled={busy}>{busy ? <LoaderCircle size={17} className="admin-spinner" aria-hidden="true" /> : <ArrowUpRight size={17} aria-hidden="true" />}{busy ? 'Verificando…' : setup ? 'Crear administrador' : 'Iniciar sesión'}</button>
    </form>
    <p className="admin-security-note"><ShieldCheck size={15} aria-hidden="true" /><span>Laboratorio local. No lo expongas a internet sin medidas de seguridad de producción. La sesión usa una cookie HttpOnly.</span></p>
  </section>;
}

function ProductForm({ original, busy, error, onSave, onClose }) {
  const [form, setForm] = useState(() => original ? { ...original, price: dopInput(original.price), stock: String(original.stock), specs: original.specs.join('\n') } : { id: '', name: '', brand: 'NEXUS', category: categories[0], description: '', price: '', stock: '0', specs: '' });
  const [validation, setValidation] = useState('');
  const change = event => setForm(current => ({ ...current, [event.target.name]: event.target.value }));
  function submit(event) {
    event.preventDefault();
    if (busy) return;
    setValidation('');
    try { onSave(productPayload(form, original)); } catch (failure) { setValidation(failure.message); }
  }
  return <form onSubmit={submit} className="admin-form" aria-busy={busy}>
    <fieldset disabled={busy} className="admin-fieldset admin-form-grid">
      <Field id="product-id" label="Código del artículo" help={original ? 'Identificador permanente; no se puede cambiar.' : '1–60 caracteres: minúsculas, números y guiones.'}><input id="product-id" name="id" data-autofocus={!original || undefined} value={form.id} onChange={change} readOnly={Boolean(original)} pattern="[a-z0-9-]{1,60}" maxLength={60} aria-describedby="product-id-help" required /></Field>
      <Field id="product-name" label="Nombre del artículo"><input id="product-name" name="name" data-autofocus={Boolean(original) || undefined} value={form.name} onChange={change} minLength={2} maxLength={120} required /></Field>
      <Field id="product-brand" label="Marca"><input id="product-brand" name="brand" value={form.brand} onChange={change} minLength={2} maxLength={60} list="admin-brands" required /><datalist id="admin-brands"><option value="NEXUS" /><option value="PULSE" /><option value="ORBIT" /></datalist></Field>
      <Field id="product-category" label="Categoría"><select id="product-category" name="category" value={form.category} onChange={change}>{categories.map(category => <option key={category}>{category}</option>)}</select></Field>
      <Field id="product-description" label="Descripción" wide><textarea id="product-description" name="description" value={form.description} onChange={change} minLength={2} maxLength={1000} rows={3} required /></Field>
      <Field id="product-price" label="Precio (RD$)" help="Pesos dominicanos, con punto y hasta 2 decimales. Máximo RD$ 1,000,000.00."><input id="product-price" name="price" inputMode="decimal" value={form.price} onChange={change} maxLength={16} aria-describedby="product-price-help" required /></Field>
      <Field id="product-stock" label="Inventario" help="Unidades enteras (0–100,000). Solo se envía si cambia."><input id="product-stock" name="stock" type="number" min="0" max="100000" step="1" value={form.stock} onChange={change} aria-describedby="product-stock-help" required /></Field>
      <Field id="product-specs" label="Especificaciones" help="Una por línea: entre 1 y 8 especificaciones de hasta 120 caracteres." wide><textarea id="product-specs" name="specs" value={form.specs} onChange={change} rows={4} maxLength={1000} aria-describedby="product-specs-help" required /></Field>
    </fieldset>
    <p className="admin-form-note"><Box size={16} aria-hidden="true" />El servidor genera una ilustración SVG original según la categoría. No necesitas subir imágenes.</p>
    <Notice>{validation || error}</Notice>
    <div className="admin-form-actions"><button className="admin-button" type="button" onClick={onClose} disabled={busy}>Cancelar</button><button className="admin-button admin-button-primary" type="submit" disabled={busy}>{busy && <LoaderCircle size={16} className="admin-spinner" aria-hidden="true" />}{busy ? 'Guardando…' : original ? 'Guardar artículo' : 'Crear artículo'}</button></div>
  </form>;
}

function DiscountForm({ original, busy, error, onSave, onClose }) {
  const [form, setForm] = useState(() => original ? { ...original, value: original.type === 'fixed' ? dopInput(original.value) : String(original.value), minSubtotal: dopInput(original.minSubtotal), maxUses: original.maxUses === null ? '' : String(original.maxUses), expiresAt: localDateInput(original.expiresAt) } : { code: '', type: 'percent', value: '', active: true, minSubtotal: '0.00', maxUses: '', expiresAt: '' });
  const [validation, setValidation] = useState('');
  const change = event => setForm(current => ({ ...current, [event.target.name]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
  function submit(event) {
    event.preventDefault();
    if (busy) return;
    setValidation('');
    try { onSave(discountPayload(form, original)); } catch (failure) { setValidation(failure.message); }
  }
  return <form onSubmit={submit} className="admin-form" aria-busy={busy}>
    <fieldset disabled={busy} className="admin-fieldset admin-form-grid">
      <Field id="discount-code" label="Código de descuento" help={original ? 'El código es permanente. El contador de usos se conserva.' : '3–32 caracteres: mayúsculas, números, guiones o guiones bajos.'} wide><input id="discount-code" name="code" data-autofocus={!original || undefined} value={form.code} onChange={change} readOnly={Boolean(original)} maxLength={32} pattern="[A-Z0-9][A-Z0-9_-]{2,31}" autoCapitalize="characters" spellCheck={false} aria-describedby="discount-code-help" required /></Field>
      <Field id="discount-type" label="Tipo de descuento"><select id="discount-type" name="type" value={form.type} onChange={event => setForm(current => ({ ...current, type: event.target.value, value: '' }))} data-autofocus={Boolean(original) || undefined}><option value="percent">Porcentaje (%)</option><option value="fixed">Monto fijo (RD$)</option></select></Field>
      <Field id="discount-value" label="Valor del descuento" help={form.type === 'percent' ? 'Porcentaje entero entre 1 y 100. Ejemplo: 15 equivale a 15%.' : 'Monto en RD$, con punto y hasta 2 decimales. Ejemplo: 250.50.'}><input id="discount-value" name="value" inputMode={form.type === 'percent' ? 'numeric' : 'decimal'} value={form.value} onChange={change} maxLength={16} aria-describedby="discount-value-help" required /></Field>
      <Field id="discount-minimum" label="Compra mínima (RD$)" help="Subtotal mínimo antes del descuento. 0.00 significa sin mínimo."><input id="discount-minimum" name="minSubtotal" inputMode="decimal" value={form.minSubtotal} onChange={change} maxLength={16} aria-describedby="discount-minimum-help" required /></Field>
      <Field id="discount-limit" label="Límite de usos" help="Opcional. Déjalo vacío para no establecer un límite."><input id="discount-limit" name="maxUses" type="number" min="1" max="1000000" step="1" value={form.maxUses} onChange={change} aria-describedby="discount-limit-help" /></Field>
      <Field id="discount-expiry" label="Fecha de vencimiento" help="Opcional. Hora local de tu navegador; debe ser futura. Se guarda en UTC. Vacío significa sin vencimiento." wide><input id="discount-expiry" name="expiresAt" type="datetime-local" value={form.expiresAt} onChange={change} aria-describedby="discount-expiry-help" /></Field>
      <div className="admin-checkbox admin-field-wide"><input id="discount-active" name="active" type="checkbox" checked={form.active} onChange={change} /><label htmlFor="discount-active">Descuento activo</label><p className="admin-help">Desactívalo para impedir nuevos usos sin eliminar su historial.</p></div>
    </fieldset>
    {original && <p className="admin-form-note">Usos registrados por el servidor: {original.used}. Este contador no es editable.</p>}
    <Notice>{validation || error}</Notice>
    <div className="admin-form-actions"><button className="admin-button" type="button" onClick={onClose} disabled={busy}>Cancelar</button><button className="admin-button admin-button-primary" type="submit" disabled={busy}>{busy && <LoaderCircle size={16} className="admin-spinner" aria-hidden="true" />}{busy ? 'Guardando…' : original ? 'Guardar descuento' : 'Crear descuento'}</button></div>
  </form>;
}

export default function Admin() {
  const [session, setSession] = useState(null);
  const [checking, setChecking] = useState(true);
  const [products, setProducts] = useState(null);
  const [discounts, setDiscounts] = useState(null);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState(null);
  const [tab, setTab] = useState('products');
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState(null);
  const [editorError, setEditorError] = useState('');
  const actionLock = useRef(false);
  const epoch = useRef(0);

  function clearAuth(message) {
    epoch.current += 1;
    setSession({ admin: null, csrfToken: null, needsSetup: false });
    setProducts(null);
    setDiscounts(null);
    setEditor(null);
    setNotice(message ? { kind: 'error', message } : null);
  }
  function report(failure) {
    if (failure.status === 401 || failure.status === 403) {
      clearAuth(failure.status === 403 ? 'La verificación de seguridad falló. Inicia sesión de nuevo; no se confirmó la operación.' : 'Tu sesión ya no es válida. Inicia sesión de nuevo; no se confirmó la operación.');
    } else setNotice({ kind: 'error', message: failure.message });
  }
  async function checkSession(signal) {
    setChecking(true);
    setNotice(null);
    try {
      const result = readAdminSession(await adminRequest('/session', { signal }));
      if (!signal?.aborted) setSession(result);
    } catch (failure) {
      if (!signal?.aborted) report(failure);
    } finally {
      if (!signal?.aborted) setChecking(false);
    }
  }
  useEffect(() => {
    document.title = 'Administración · NEXUS';
    const controller = new AbortController();
    checkSession(controller.signal);
    return () => controller.abort();
  }, []);

  async function refreshData(token = session?.csrfToken, signal, generation = epoch.current) {
    const [catalog, offers] = await Promise.all([adminRequest('/products', { csrfToken: token, signal }), adminRequest('/discounts', { csrfToken: token, signal })]);
    const nextProducts = readProducts(catalog);
    if (!Array.isArray(offers.discounts)) throw new Error('La API devolvió una lista de descuentos no válida.');
    if (signal?.aborted || generation !== epoch.current) throw new DOMException('Lectura cancelada.', 'AbortError');
    setProducts(nextProducts);
    setDiscounts(offers.discounts);
    return { products: nextProducts, discounts: offers.discounts };
  }
  useEffect(() => {
    if (!session?.admin) return;
    const controller = new AbortController();
    const generation = ++epoch.current;
    setLoading(true);
    refreshData(session.csrfToken, controller.signal, generation).catch(failure => {
      if (!controller.signal.aborted && generation === epoch.current) report(failure);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [session?.csrfToken]);

  async function reload() {
    if (actionLock.current || loading) return;
    setLoading(true);
    setNotice(null);
    try { await refreshData(); } catch (failure) { report(failure); } finally { setLoading(false); }
  }
  async function logout() {
    if (actionLock.current) return;
    actionLock.current = true;
    setWorking(true);
    setNotice(null);
    try {
      const result = await adminRequest('/logout', { method: 'POST', csrfToken: session.csrfToken });
      if (result.ok !== true) throw new Error('El servidor no confirmó el cierre de sesión. Vuelve a intentar.');
      const verified = readAdminSession(await adminRequest('/session'));
      if (verified.admin) throw new Error('La sesión sigue activa en el servidor. Vuelve a intentar cerrarla.');
      clearAuth();
      setSession(verified);
      setNotice({ kind: 'success', message: 'Sesión cerrada en el servidor.' });
    } catch (failure) { report(failure); } finally { actionLock.current = false; setWorking(false); }
  }
  function openEditor(kind, original = null) {
    setEditorError('');
    setNotice(null);
    setEditor({ kind, original });
  }
  function closeEditor() { if (!actionLock.current) { setEditor(null); setEditorError(''); } }
  async function save(kind, original, payload, fromEditor = true) {
    if (actionLock.current) return;
    if (!Object.keys(payload).length) { closeEditor(); setNotice({ kind: 'success', message: 'No hay cambios que guardar.' }); return; }
    actionLock.current = true;
    setWorking(true);
    setEditorError('');
    setNotice(null);
    let accepted = false;
    try {
      const id = original ? (kind === 'products' ? original.id : original.code) : (kind === 'products' ? payload.id : payload.code);
      await adminRequest(`/${kind}${original ? `/${encodeURIComponent(id)}` : ''}`, { method: original ? 'PATCH' : 'POST', body: payload, csrfToken: session.csrfToken });
      accepted = true;
      const refreshed = await refreshData();
      const saved = refreshed[kind].find(item => (kind === 'products' ? item.id : item.code) === id);
      if (!saved || Object.entries(payload).some(([key, value]) => key !== 'expectedStock' && JSON.stringify(saved[key]) !== JSON.stringify(value))) {
        throw new Error('La lectura posterior no coincide con los cambios enviados. Actualiza los datos antes de reintentar.');
      }
      setEditor(null);
      setNotice({ kind: 'success', message: kind === 'products' ? 'Artículo guardado y verificado en el catálogo.' : 'Descuento guardado y verificado en el servidor.' });
    } catch (failure) {
      if (failure.status === 401 || failure.status === 403) report(failure);
      else {
        const message = accepted ? `El servidor aceptó el cambio, pero no pudimos verificarlo. ${failure.message} No repitas una creación sin actualizar primero.` : failure.message;
        if (fromEditor) setEditorError(message); else setNotice({ kind: 'error', message });
      }
    } finally { actionLock.current = false; setWorking(false); }
  }
  const ready = products !== null && discounts !== null;
  const matches = (products ?? []).filter(product => `${product.id} ${product.name} ${product.brand} ${product.category}`.toLocaleLowerCase('es').includes(search.trim().toLocaleLowerCase('es')));
  const blocked = working || loading;
  const activeTab = tab === 'products';
  function tabKeys(event) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'products' : event.key === 'End' ? 'discounts' : activeTab ? 'discounts' : 'products';
    setTab(next);
    document.getElementById(`admin-tab-${next}`)?.focus();
  }

  return <div className="admin-page">
    <a className="admin-skip" href="#admin-content">Saltar al contenido</a>
    <div className="admin-local-strip"><span className="admin-led" />LABORATORIO LOCAL<span className="admin-local-detail">Administración del catálogo · DOP</span></div>
    <header className="admin-header"><a href="/" className="admin-brand" aria-label="NEXUS, volver a la tienda"><Layers3 size={29} aria-hidden="true" /><span>NEXUS<span className="admin-brand-dot">®</span></span><span className="admin-brand-divider" /><span className="admin-brand-admin">ADMIN</span></a><div className="admin-header-actions"><a href="/" className="admin-store-link"><ArrowLeft size={15} aria-hidden="true" />Volver a la tienda</a>{session?.admin && <><div className="admin-account"><strong>{session.admin.name}</strong><span>{session.admin.email}</span></div><button className="admin-button" onClick={logout} disabled={working}><LogOut size={16} aria-hidden="true" />Cerrar sesión</button></>}</div></header>
    <main id="admin-content" className="admin-main">
      {checking ? <Busy /> : !session ? <section className="admin-connection"><h1>Sin conexión al panel</h1><Notice>{notice?.message}</Notice><button className="admin-button admin-button-primary" onClick={() => checkSession()}><RefreshCw size={16} aria-hidden="true" />Reintentar conexión</button></section> : !session.admin ? <div className="admin-auth-layout"><div className="admin-auth-intro"><p className="admin-eyebrow">NEXUS / OPERACIONES</p><h2>El control,<br /><span>de tu lado.</span></h2><p>Un solo lugar para mantener tus artículos al día y gestionar los descuentos de tu tienda.</p><div className="admin-auth-feature"><Package size={19} aria-hidden="true" /><span>Catálogo e inventario<ChevronRight size={15} aria-hidden="true" /></span></div><div className="admin-auth-feature"><Tag size={19} aria-hidden="true" /><span>Descuentos y condiciones<ChevronRight size={15} aria-hidden="true" /></span></div><p className="admin-auth-footnote">DATOS REALES DEL LABORATORIO. SIN MÉTRICAS SIMULADAS.</p></div><div><Notice kind={notice?.kind}>{notice?.message}</Notice><AuthForm key={session.needsSetup ? 'setup' : 'login'} setup={session.needsSetup} onAuthenticated={result => { setNotice(null); setSession(result); }} /></div></div> : <>
        <div className="admin-page-title"><div><p className="admin-eyebrow">NEXUS / ADMINISTRACIÓN</p><h1>Centro de control<span>.</span></h1><p>Tu catálogo, tus reglas. Cambios guardados directamente en el laboratorio.</p></div><span className="admin-environment"><ShieldCheck size={16} aria-hidden="true" />Acceso autenticado · local</span></div>
        <section className="admin-summary" aria-label="Resumen de los datos del servidor"><div><Package size={19} aria-hidden="true" /><span>Artículos publicados</span><strong>{products?.length ?? '—'}</strong></div><div><Box size={19} aria-hidden="true" /><span>Unidades disponibles</span><strong>{products ? products.reduce((sum, product) => sum + product.stock, 0).toLocaleString('es-DO') : '—'}</strong></div><div><Tag size={19} aria-hidden="true" /><span>Descuentos habilitados</span><strong>{discounts ? discounts.filter(discount => discount.active).length : '—'}</strong></div></section>
        <Notice kind={notice?.kind}>{notice?.message}</Notice>
        <section className="admin-workspace" aria-label="Gestión de la tienda"><div className="admin-workspace-nav"><div className="admin-tabs" role="tablist" aria-label="Secciones de administración" onKeyDown={tabKeys}><button id="admin-tab-products" role="tab" aria-label="Artículos" aria-selected={activeTab} aria-controls="admin-panel-products" tabIndex={activeTab ? 0 : -1} onClick={() => setTab('products')}><Package size={17} aria-hidden="true" />Artículos<span>{products?.length ?? '—'}</span></button><button id="admin-tab-discounts" role="tab" aria-label="Descuentos" aria-selected={!activeTab} aria-controls="admin-panel-discounts" tabIndex={!activeTab ? 0 : -1} onClick={() => setTab('discounts')}><Tag size={17} aria-hidden="true" />Descuentos<span>{discounts?.length ?? '—'}</span></button></div><button className="admin-button admin-refresh" onClick={reload} disabled={blocked}><RefreshCw size={15} className={loading ? 'admin-spinner' : ''} aria-hidden="true" />Actualizar datos</button></div>
          <div id={`admin-panel-${tab}`} role="tabpanel" aria-labelledby={`admin-tab-${tab}`} tabIndex={0}>
            <div className="admin-toolbar"><div><h2>{activeTab ? 'Catálogo de artículos' : 'Códigos de descuento'}</h2><p>{activeTab ? 'Precios en RD$ e inventario disponible.' : 'Configura beneficios y conserva el historial de uso.'}</p></div><button className="admin-button admin-button-primary" onClick={() => openEditor(tab)} disabled={blocked || !ready}><Plus size={17} aria-hidden="true" />{activeTab ? 'Nuevo artículo' : 'Nuevo descuento'}</button></div>
            {activeTab && <div className="admin-search"><Search size={17} aria-hidden="true" /><label htmlFor="admin-product-search" className="sr-only">Buscar artículos</label><input id="admin-product-search" type="search" placeholder="Buscar por nombre, código, marca o categoría…" value={search} onChange={event => setSearch(event.target.value)} /><span>{products ? `${matches.length} resultados` : '—'}</span></div>}
            {!ready && loading ? <Busy>Cargando catálogo y descuentos…</Busy> : !ready ? <div className="admin-empty"><Package size={28} aria-hidden="true" /><h3>No pudimos cargar los datos</h3><p>Comprueba la conexión y pulsa «Actualizar datos». No se muestran cifras de demostración.</p></div> : activeTab ? matches.length ? <div className="admin-table-scroll"><table className="admin-table"><caption className="sr-only">Artículos del catálogo</caption><thead><tr><th scope="col">Artículo</th><th scope="col">Categoría</th><th scope="col">Precio</th><th scope="col">Inventario</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead><tbody>{matches.map(product => <tr key={product.id}><td><div className="admin-product-cell"><img src={product.image} alt="" width="48" height="48" loading="lazy" /><div><strong>{product.name}</strong><span>{product.brand} <span aria-hidden="true">/</span> {product.id}</span></div></div></td><td><span className="admin-category">{product.category}</span></td><td className="admin-money">{formatDop(product.price)}</td><td><span className={`admin-stock${product.stock === 0 ? ' admin-stock-empty' : ''}`}>{product.stock === 0 ? 'Agotado' : `${product.stock} unidades`}</span></td><td><button className="admin-button admin-edit" aria-label={`Editar ${product.name}`} disabled={blocked} onClick={() => openEditor('products', product)}><Pencil size={15} aria-hidden="true" /><span>Editar</span></button></td></tr>)}</tbody></table></div> : <div className="admin-empty"><Search size={29} aria-hidden="true" /><h3>{search ? 'Sin coincidencias' : 'Tu catálogo empieza aquí'}</h3><p>{search ? 'Prueba con otro nombre, código, marca o categoría.' : 'Crea tu primer artículo con el botón «Nuevo artículo».'}</p></div> : discounts.length ? <div className="admin-table-scroll"><table className="admin-table admin-discount-table"><caption className="sr-only">Descuentos y condiciones de uso</caption><thead><tr><th scope="col">Código / beneficio</th><th scope="col">Estado</th><th scope="col">Usos</th><th scope="col">Compra mínima</th><th scope="col">Vencimiento</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead><tbody>{discounts.map(discount => <tr key={discount.code}><td><div className="admin-discount-code"><strong>{discount.code}</strong><span>{discount.type === 'percent' ? `${discount.value}% de descuento` : `${formatDop(discount.value)} de descuento`}</span></div></td><td><span className={`admin-badge${discount.active ? ' admin-badge-active' : ''}`}>{discount.active ? 'Activo' : 'Inactivo'}</span>{discount.expiresAt && Date.parse(discount.expiresAt) <= Date.now() ? <small className="admin-condition">Vencido</small> : discount.maxUses !== null && discount.used >= discount.maxUses ? <small className="admin-condition">Límite alcanzado</small> : null}</td><td className="admin-uses">{discount.used} / {discount.maxUses ?? 'sin límite'}</td><td className="admin-money">{formatDop(discount.minSubtotal)}</td><td className="admin-expiry">{discount.expiresAt ? <time dateTime={discount.expiresAt}>{new Date(discount.expiresAt).toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short' })}</time> : 'Sin vencimiento'}</td><td><div className="admin-row-actions"><button className="admin-button admin-edit" aria-label={`Editar descuento ${discount.code}`} disabled={blocked} onClick={() => openEditor('discounts', discount)}><Pencil size={15} aria-hidden="true" /><span>Editar</span></button><button className="admin-button admin-toggle" aria-label={`${discount.active ? 'Desactivar' : 'Activar'} descuento ${discount.code}`} disabled={blocked} onClick={() => save('discounts', discount, { active: !discount.active }, false)}>{discount.active ? 'Desactivar' : 'Activar'}</button></div></td></tr>)}</tbody></table></div> : <div className="admin-empty"><Tag size={29} aria-hidden="true" /><h3>Descuentos con intención</h3><p>Crea un código y define su beneficio, condiciones y disponibilidad.</p></div>}
            {!activeTab && ready && <p className="admin-table-footnote">Fechas en la hora local de tu navegador. «Activo» indica habilitación; también se aplican vencimiento, compra mínima y límite de usos.</p>}
          </div>
        </section>
      </>}
    </main>
    <footer className="admin-footer"><span>NEXUS® / PANEL DE ADMINISTRACIÓN</span><span>Laboratorio local · Precios en pesos dominicanos (RD$)</span></footer>
    {editor && session?.admin && <Dialog open viewKey={`${editor.kind}-${editor.original?.id ?? editor.original?.code ?? 'new'}`} titleId="admin-editor-title" onClose={closeEditor}><div className="admin-editor"><p className="admin-eyebrow">{editor.kind === 'products' ? 'CATÁLOGO / ARTÍCULOS' : 'PROMOCIONES / DESCUENTOS'}</p><h2 id="admin-editor-title">{editor.kind === 'products' ? editor.original ? 'Editar artículo' : 'Nuevo artículo' : editor.original ? 'Editar descuento' : 'Nuevo descuento'}</h2><p className="admin-editor-description">{editor.kind === 'products' ? 'Información que verá el cliente en la tienda.' : 'Las condiciones se comprueban en el servidor al aplicar el código.'}</p>{editor.kind === 'products' ? <ProductForm original={editor.original} busy={working} error={editorError} onSave={payload => save('products', editor.original, payload)} onClose={closeEditor} /> : <DiscountForm original={editor.original} busy={working} error={editorError} onSave={payload => save('discounts', editor.original, payload)} onClose={closeEditor} />}</div></Dialog>}
  </div>;
}
