import { z } from 'zod';
import { ApiError, getItem } from './orders.mjs';
import { BatchGetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

export const discountCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{2,31}$/);
export const cartItemsSchema = z.array(z.object({ productId: z.string().regex(/^[a-z0-9-]{1,60}$/), quantity: z.number().int().min(1).max(20) }).strict()).min(1).max(20);
const quoteSchema = z.object({ items: cartItemsSchema, discountCode: discountCodeSchema.optional() }).strict();
const discountFields = z.object({
  type: z.enum(['percent', 'fixed']),
  value: z.number().int().min(1).max(100000000),
  active: z.boolean(),
  minSubtotal: z.number().int().min(0).max(100000000),
  maxUses: z.number().int().min(1).max(1000000).nullable(),
  expiresAt: z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString()).nullable(),
}).strict();
const createDiscountSchema = discountFields.extend({
  code: discountCodeSchema,
  active: discountFields.shape.active.default(true),
  minSubtotal: discountFields.shape.minSubtotal.default(0),
  maxUses: discountFields.shape.maxUses.default(null),
  expiresAt: discountFields.shape.expiresAt.default(null),
}).strict();
const patchDiscountSchema = discountFields.partial().strict().refine(value => Object.keys(value).length > 0);
const publicDiscount = ({ code, type, value, active, minSubtotal, maxUses, expiresAt, used, version, createdAt }) => ({ code, type, value, active, minSubtotal, maxUses, expiresAt, used, version, createdAt });

function validateDiscountValue(discount) {
  if (discount.type === 'percent' && discount.value > 100) throw new ApiError(400, 'El porcentaje del cupón debe estar entre 1 y 100');
}

export function normalizeCartLines(items) {
  const counts = new Map();
  for (const line of items) counts.set(line.productId, (counts.get(line.productId) || 0) + line.quantity);
  if ([...counts.values()].some(qty => qty > 20)) throw new ApiError(400, 'Máximo 20 unidades por producto');
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([productId, quantity]) => ({ productId, quantity }));
}

export async function readCartItems(ctx, lines, { checkStock = false } = {}) {
  const result = await ctx.db.send(new BatchGetCommand({ RequestItems: { [ctx.table]: { Keys: lines.map(line => ({ pk: `PRODUCT#${line.productId}` })), ConsistentRead: true } } }));
  if (result.UnprocessedKeys?.[ctx.table]?.Keys?.length) throw new Error('Incomplete inventory read');
  const catalog = result.Responses[ctx.table];
  return lines.map(line => {
    const product = catalog.find(p => p.pk === `PRODUCT#${line.productId}` && p.id === line.productId);
    if (!product || product.imagePending) throw new ApiError(404, 'Producto no encontrado');
    if (checkStock && product.stock < line.quantity) throw new ApiError(409, 'Inventario insuficiente');
    return { ...line, name: product.name, unitPrice: product.price };
  });
}

export async function resolveDiscount(ctx, code, subtotal) {
  if (code === undefined) return { coupon: null, subtotal, discount: 0, total: subtotal, discountCode: null, currency: 'DOP' };
  const coupon = await getItem(ctx, `DISCOUNT#${code}`);
  if (!coupon) throw new ApiError(400, 'Cupón no válido');
  if (!coupon.active) throw new ApiError(400, 'Cupón desactivado');
  if (coupon.expiresAt !== null && Date.parse(coupon.expiresAt) <= Date.now()) throw new ApiError(400, 'Cupón vencido');
  if (subtotal < coupon.minSubtotal) throw new ApiError(400, 'El pedido no alcanza el subtotal mínimo del cupón');
  if (coupon.maxUses !== null && coupon.used >= coupon.maxUses) throw new ApiError(409, 'Cupón agotado');
  const discount = Math.min(subtotal, coupon.type === 'fixed' ? coupon.value : Math.floor(subtotal * coupon.value / 100));
  return { coupon, subtotal, discount, total: subtotal - discount, discountCode: code, currency: 'DOP' };
}

export function discountTransaction(ctx, coupon) {
  if (!coupon) return [];
  const conditions = ['#version = :version', '#active = :active'];
  const names = { '#version': 'version', '#active': 'active' };
  const values = { ':one': 1, ':version': coupon.version, ':active': true };
  if (coupon.maxUses !== null) { conditions.push('used < :maxUses'); values[':maxUses'] = coupon.maxUses; }
  if (coupon.expiresAt !== null) {
    conditions.push('#expiresAt > :now'); names['#expiresAt'] = 'expiresAt'; values[':now'] = new Date().toISOString();
  }
  return [{ Update: {
    TableName: ctx.table,
    Key: { pk: `DISCOUNT#${coupon.code}` },
    UpdateExpression: 'SET used = used + :one',
    ConditionExpression: conditions.join(' AND '),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  } }];
}

export function registerDiscountRoutes(app, ctx, security) {
  app.post('/api/cart/quote', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const parsed = quoteSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(400, 'Revisa los datos del carrito');
    const items = await readCartItems(ctx, normalizeCartLines(parsed.data.items), { checkStock: true });
    const { coupon, ...totals } = await resolveDiscount(ctx, parsed.data.discountCode, items.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0));
    res.json({ items, ...totals });
  });
  app.get('/api/admin/discounts', security.requireAdmin, async (req, res) => {
    const discounts = [];
    let cursor;
    do {
      const page = await ctx.db.send(new ScanCommand({ TableName: ctx.table, ConsistentRead: true, FilterExpression: 'begins_with(pk, :prefix)', ExpressionAttributeValues: { ':prefix': 'DISCOUNT#' }, ...(cursor ? { ExclusiveStartKey: cursor } : {}) }));
      discounts.push(...(page.Items || []).map(publicDiscount));
      cursor = page.LastEvaluatedKey;
    } while (cursor);
    res.json({ discounts: discounts.sort((a, b) => a.code.localeCompare(b.code)) });
  });
  app.post('/api/admin/discounts', security.requireAdmin, security.requireWrite, async (req, res) => {
    const parsed = createDiscountSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(400, 'Revisa los datos del cupón');
    const entry = { ...parsed.data, used: 0, version: 1, createdAt: new Date().toISOString() };
    validateDiscountValue(entry);
    if (entry.expiresAt !== null && Date.parse(entry.expiresAt) <= Date.now()) throw new ApiError(400, 'La fecha de vencimiento del cupón debe ser futura');
    const pk = `DISCOUNT#${entry.code}`;
    try { await ctx.db.send(new PutCommand({ TableName: ctx.table, Item: { pk, ...entry }, ConditionExpression: 'attribute_not_exists(pk)' })); }
    catch (error) { if (error.name === 'ConditionalCheckFailedException') throw new ApiError(409, 'Ya existe un cupón con ese código'); throw error; }
    const saved = await getItem(ctx, pk);
    if (!saved) throw new Error('Discount write unavailable');
    res.status(201).json({ discount: publicDiscount(saved) });
  });
  app.patch('/api/admin/discounts/:code', security.requireAdmin, security.requireWrite, async (req, res) => {
    const code = discountCodeSchema.safeParse(req.params.code);
    const parsed = patchDiscountSchema.safeParse(req.body);
    if (!code.success || !parsed.success) throw new ApiError(400, 'Revisa los datos del cupón');
    const pk = `DISCOUNT#${code.data}`;
    const current = await getItem(ctx, pk);
    if (!current) throw new ApiError(404, 'Cupón no encontrado');
    validateDiscountValue({ ...current, ...parsed.data });
    if (parsed.data.expiresAt != null && Date.parse(parsed.data.expiresAt) <= Date.now()) throw new ApiError(400, 'La fecha de vencimiento del cupón debe ser futura');
    const names = { '#version': 'version' };
    const values = { ':previousVersion': current.version, ':nextVersion': current.version + 1 };
    const assignments = ['#version = :nextVersion'];
    for (const [field, value] of Object.entries(parsed.data)) {
      names[`#${field}`] = field;
      values[`:${field}`] = value;
      assignments.push(`#${field} = :${field}`);
    }
    let result;
    try {
      result = await ctx.db.send(new UpdateCommand({ TableName: ctx.table, Key: { pk }, UpdateExpression: `SET ${assignments.join(', ')}`, ConditionExpression: '#version = :previousVersion', ExpressionAttributeNames: names, ExpressionAttributeValues: values, ReturnValues: 'ALL_NEW' }));
    } catch (error) {
      if (error.name === 'ConditionalCheckFailedException') throw new ApiError(409, 'El cupón fue modificado; vuelve a cargarlo');
      throw error;
    }
    const saved = await getItem(ctx, pk);
    if (!saved || saved.version < result.Attributes.version) throw new Error('Discount update unavailable');
    res.json({ discount: publicDiscount(result.Attributes) });
  });
}
