import { z } from 'zod';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { cartItemsSchema, normalizeCartLines, readCartItems, discountCodeSchema, resolveDiscount, discountTransaction } from './discounts.mjs';
const text = max => z.string().trim().min(2).max(max).refine(value => !/[<>\u0000-\u001f\u007f]/.test(value));
const schema = z.object({
  customer: z.object({ name: text(100), email: z.string().trim().email().max(254).toLowerCase(), address: text(500), city: text(100) }).strict(),
  items: z.lazy(() => cartItemsSchema),
  idempotencyKey: z.string().uuid(),
  discountCode: z.lazy(() => discountCodeSchema).optional(),
}).strict();
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export async function getItem(ctx, pk) {
  return (await ctx.db.send(new GetCommand({ TableName: ctx.table, Key: { pk }, ConsistentRead: true }))).Item;
}
export const publicOrder = ({ pk, ...order }) => order;
export async function createOrder(ctx, body) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(400, 'Revisa los datos del pedido');
  body = parsed.data;
  const lines = normalizeCartLines(body.items);
  const fingerprint = createHash('sha256').update(JSON.stringify({ customer: body.customer, items: lines, ...(body.discountCode === undefined ? {} : { discountCode: body.discountCode }) })).digest('hex');
  const replay = async () => {
    const previous = await getItem(ctx, `IDEMPOTENCY#${body.idempotencyKey}`);
    if (!previous) return null;
    if (previous.fingerprint !== fingerprint) throw new ApiError(409, 'La clave de idempotencia ya tiene otro pedido');
    const saved = await getItem(ctx, `ORDER#${previous.orderId}`);
    if (!saved) throw new Error('Committed order unavailable');
    return publicOrder(saved);
  };
  const previous = await replay();
  if (previous) return previous;
  const items = await readCartItems(ctx, lines);
  const id = randomUUID();
  let pricing;
  try { pricing = await resolveDiscount(ctx, body.discountCode, items.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0)); }
  catch (error) {
    // Another request with this key may have committed between the first replay read and coupon read.
    const saved = await replay();
    if (saved) return saved;
    throw error;
  }
  const { coupon, ...totals } = pricing;
  const order = { id, status: 'received', items, ...totals, createdAt: new Date().toISOString(), customer: body.customer, trackingToken: randomBytes(32).toString('hex') };
  try { await ctx.db.send(new TransactWriteCommand({ TransactItems: [
    ...discountTransaction(ctx, coupon),
    ...items.map(line => ({ Update: { TableName: ctx.table, Key: { pk: `PRODUCT#${line.productId}` }, UpdateExpression: 'SET stock = stock - :qty', ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(imagePending) AND stock >= :qty AND price = :price', ExpressionAttributeValues: { ':qty': line.quantity, ':price': line.unitPrice } } })),
    { Put: { TableName: ctx.table, Item: { pk: `ORDER#${id}`, ...order }, ConditionExpression: 'attribute_not_exists(pk)' } },
    { Put: { TableName: ctx.table, Item: { pk: `IDEMPOTENCY#${body.idempotencyKey}`, fingerprint, orderId: id }, ConditionExpression: 'attribute_not_exists(pk)' } },
    { Put: { TableName: ctx.table, Item: { pk: `OUTBOX#${id}`, orderId: id, kind: 'OUTBOX', createdAt: order.createdAt }, ConditionExpression: 'attribute_not_exists(pk)' } },
  ] })); } catch (error) {
    const saved = await replay();
    if (saved) return saved;
    if (coupon && error.name === 'TransactionCanceledException' && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed') throw new ApiError(409, 'El cupón cambió, venció o agotó sus usos; vuelve a revisar el pedido');
    if (error.name === 'TransactionCanceledException' && error.CancellationReasons?.some(r => r.Code === 'ConditionalCheckFailed')) throw new ApiError(409, 'Inventario insuficiente o modificado');
    throw error;
  }
  return order;
}
