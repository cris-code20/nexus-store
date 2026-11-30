import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { PutCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { getItem, ApiError } from './orders.mjs';
import { listProducts, createProduct, updateProduct } from './products.mjs';

const derive = promisify(scrypt);
const setupSchema = z.object({ name: z.string().trim().min(2).max(120), email: z.string().trim().email().max(254).toLowerCase(), password: z.string().min(12).max(128) }).strict();
const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/api/admin', maxAge: 28800000, secure: false };
const publicAdmin = admin => ({ id: 'primary', name: admin.name, email: admin.email });
const hashToken = token => createHash('sha256').update(token).digest('hex');
function cookieToken(req) {
  const tokens = (req.headers.cookie || '').split(';').map(part => part.trim()).filter(part => part.startsWith('nexus_admin='));
  return tokens.length === 1 && /^nexus_admin=[a-f0-9]{64}$/.test(tokens[0]) ? tokens[0].slice('nexus_admin='.length) : null;
}
async function currentSession(ctx, req) {
  const token = cookieToken(req);
  if (!token) return null;
  const session = await getItem(ctx, `SESSION#${hashToken(token)}`);
  if (!session || session.adminId !== 'primary' || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now() / 1000) return null;
  return session;
}
async function issueSession(ctx, res, admin) {
  const token = randomBytes(32).toString('hex');
  const session = { pk: `SESSION#${hashToken(token)}`, adminId: 'primary', csrfToken: randomBytes(32).toString('hex'), expiresAt: Math.floor(Date.now() / 1000) + 28800 };
  await ctx.db.send(new PutCommand({ TableName: ctx.table, Item: session, ConditionExpression: 'attribute_not_exists(pk)' }));
  if (!(await getItem(ctx, session.pk))) throw new Error('Session write unavailable');
  res.cookie('nexus_admin', token, cookieOptions);
  return { admin: publicAdmin(admin), csrfToken: session.csrfToken, needsSetup: false };
}

function localOrigin(req) {
  const host = req.headers.host;
  if (typeof host !== 'string' || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/.test(host)) throw new ApiError(403, 'Origen local requerido');
  try { return new URL(`${req.protocol}://${host}`).origin; }
  catch { throw new ApiError(403, 'Origen local requerido'); }
}
function requireOrigin(req) {
  const sameOrigin = localOrigin(req);
  const origin = req.headers.origin;
  if (req.headers['sec-fetch-site'] === 'cross-site' || typeof origin !== 'string' || ![sameOrigin, 'http://127.0.0.1:5180'].includes(origin)) throw new ApiError(403, 'Origen local requerido');
}

export function registerAdminRoutes(app, ctx) {
  // Socket identity, not untrusted proxy headers or attacker-selected email.
  const failures = new Map();
  const reserveLogin = (req, res) => {
    const now = Date.now();
    for (const [key, entry] of failures) if (entry.until <= now) failures.delete(key);
    const key = req.socket.remoteAddress || 'local';
    const entry = failures.get(key) || { count: 0, until: now + 15 * 60 * 1000 };
    if (entry.count >= 5) {
      res.set('Retry-After', String(Math.ceil((entry.until - now) / 1000)));
      throw new ApiError(429, 'Demasiados intentos; vuelve a intentarlo más tarde');
    }
    // Reserve before asynchronous password work to bound concurrent attempts.
    if (!failures.has(key) && failures.size >= 1000) failures.delete(failures.keys().next().value);
    entry.count += 1;
    failures.set(key, entry);
    return key;
  };
  app.use('/api/admin', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    localOrigin(req);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) requireOrigin(req);
    next();
  });
  app.get('/api/admin/session', async (req, res) => {
    const admin = await getItem(ctx, 'ADMIN#primary');
    const session = admin && await currentSession(ctx, req);
    res.json({ admin: session ? publicAdmin(admin) : null, csrfToken: session ? session.csrfToken : null, needsSetup: !admin });
  });
  app.post('/api/admin/setup', async (req, res) => {
    const parsed = setupSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(400, 'Revisa los datos de administración');
    if (await getItem(ctx, 'ADMIN#primary')) throw new ApiError(409, 'La administración ya está configurada');
    const { name, email, password } = parsed.data;
    const passwordSalt = randomBytes(16).toString('hex');
    const passwordHash = (await derive(password, passwordSalt, 64)).toString('hex');
    const admin = { pk: 'ADMIN#primary', name, email, passwordSalt, passwordHash };
    try { await ctx.db.send(new PutCommand({ TableName: ctx.table, Item: admin, ConditionExpression: 'attribute_not_exists(pk)' })); }
    catch (error) { if (error.name === 'ConditionalCheckFailedException') throw new ApiError(409, 'La administración ya está configurada'); throw error; }
    const saved = await getItem(ctx, admin.pk);
    if (!saved || saved.passwordHash !== passwordHash) throw new Error('Admin write unavailable');
    res.status(201).json(await issueSession(ctx, res, saved));
  });
  app.post('/api/admin/login', async (req, res) => {
    const parsed = setupSchema.omit({ name: true }).extend({ password: z.string().min(1).max(128) }).safeParse(req.body);
    if (!parsed.success) throw new ApiError(400, 'Revisa los datos de acceso');
    const loginKey = reserveLogin(req, res);
    const admin = await getItem(ctx, 'ADMIN#primary');
    const candidate = await derive(parsed.data.password, admin?.passwordSalt || '00000000000000000000000000000000', 64);
    const expected = Buffer.from(admin?.passwordHash || '00'.repeat(64), 'hex');
    const matches = expected.length === candidate.length && timingSafeEqual(expected, candidate);
    if (!admin || !matches || admin.email !== parsed.data.email) throw new ApiError(401, 'Credenciales inválidas');
    failures.delete(loginKey);
    const previous = await currentSession(ctx, req);
    if (previous) {
      await ctx.db.send(new DeleteCommand({ TableName: ctx.table, Key: { pk: previous.pk } }));
      if (await getItem(ctx, previous.pk)) throw new Error('Session invalidation unavailable');
    }
    res.json(await issueSession(ctx, res, admin));
  });
  const requireAdmin = async (req, res, next) => {
    try {
      const session = await currentSession(ctx, req);
      if (!session || !(await getItem(ctx, 'ADMIN#primary'))) throw new ApiError(401, 'Acceso de administrador requerido');
      req.adminSession = session;
      next();
    } catch (error) { next(error); }
  };
  const requireWrite = async (req, res, next) => {
    try {
      requireOrigin(req);
      if (!req.adminSession) throw new ApiError(401, 'Acceso de administrador requerido');
      const supplied = req.headers['x-csrf-token'];
      const expected = req.adminSession.csrfToken;
      if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied) || typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected) || !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex'))) throw new ApiError(403, 'Token CSRF inválido');
      next();
    } catch (error) { next(error); }
  };
  app.post('/api/admin/logout', requireAdmin, requireWrite, async (req, res) => {
    await ctx.db.send(new DeleteCommand({ TableName: ctx.table, Key: { pk: req.adminSession.pk } }));
    if (await getItem(ctx, req.adminSession.pk)) throw new Error('Session invalidation unavailable');
    const { maxAge, ...clearOptions } = cookieOptions;
    res.clearCookie('nexus_admin', clearOptions);
    res.json({ ok: true });
  });
  app.get('/api/admin/products', requireAdmin, async (req, res) => { res.json({ products: await listProducts(ctx) }); });
  app.post('/api/admin/products', requireAdmin, requireWrite, async (req, res) => { res.status(201).json({ product: await createProduct(ctx, req.body) }); });
  app.patch('/api/admin/products/:id', requireAdmin, requireWrite, async (req, res) => { res.json({ product: await updateProduct(ctx, req.params.id, req.body) }); });
  return { requireAdmin, requireWrite };
}
