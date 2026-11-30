import { ScanCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { products as seeds, illustration } from './catalog.mjs';
import { getItem, ApiError } from './orders.mjs';

const fields = {
  name: z.string().trim().min(2).max(120),
  brand: z.string().trim().min(2).max(60),
  category: z.enum(['Componentes', 'Periféricos', 'Monitores', 'Laptops']),
  description: z.string().trim().min(2).max(1000),
  price: z.number().int().min(1).max(100000000),
  stock: z.number().int().min(0).max(100000),
  specs: z.array(z.string().trim().min(1).max(120)).min(1).max(8),
};
const createSchema = z.object({ id: z.string().regex(/^[a-z0-9-]{1,60}$/), ...fields }).strict();
const categoryShapes = { Componentes: 'cpu', 'Periféricos': 'keyboard', Monitores: 'monitor', Laptops: 'laptop' };
export async function createProduct(ctx, body) {
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) throw new ApiError(400, 'Revisa los datos del producto');
  const product = { ...parsed.data, image: `/api/images/${parsed.data.id}.svg` };
  const pk = `PRODUCT#${product.id}`;
  try { await ctx.db.send(new PutCommand({ TableName: ctx.table, Item: { pk, ...product, imagePending: true }, ConditionExpression: 'attribute_not_exists(pk)' })); }
  catch (error) {
    if (error.name !== 'ConditionalCheckFailedException') throw error;
    const existing = await getItem(ctx, pk);
    // A failed cross-service write can be resumed only with the identical article.
    if (!existing?.imagePending || !Object.entries(product).every(([key, value]) => JSON.stringify(existing[key]) === JSON.stringify(value))) throw new ApiError(409, 'El producto ya existe');
  }
  // Only trusted server constants enter the SVG, never names, URLs or uploaded markup.
  await ctx.s3.send(new PutObjectCommand({ Bucket: ctx.bucket, Key: `${product.id}.svg`, ContentType: 'image/svg+xml; charset=utf-8', Body: illustration({ shape: categoryShapes[product.category], color: '#a78bfa' }) }));
  await ctx.db.send(new UpdateCommand({ TableName: ctx.table, Key: { pk }, UpdateExpression: 'REMOVE imagePending', ConditionExpression: 'attribute_exists(pk)' }));
  const saved = await getItem(ctx, `PRODUCT#${product.id}`);
  if (!saved) throw new Error('Product write unavailable');
  return publicProduct(saved);
}

const patchSchema = z.object(fields).partial().extend({ expectedStock: fields.stock.optional() }).strict();
export async function updateProduct(ctx, id, body) {
  if (!/^[a-z0-9-]{1,60}$/.test(id)) throw new ApiError(400, 'Identificador inválido');
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) throw new ApiError(400, 'Revisa los datos del producto');
  const { expectedStock, ...changes } = parsed.data;
  if (!Object.keys(changes).length || (expectedStock !== undefined && changes.stock === undefined)) throw new ApiError(400, 'Indica los campos que deseas modificar');
  if (changes.stock !== undefined && expectedStock === undefined) throw new ApiError(409, 'Confirma el inventario actual antes de modificarlo');
  const names = {};
  const values = {};
  const assignments = Object.entries(changes).map(([key, value], index) => {
    names[`#f${index}`] = key;
    values[`:v${index}`] = value;
    return `#f${index} = :v${index}`;
  });
  let condition = 'attribute_exists(pk)';
  if (changes.stock !== undefined) {
    condition += ' AND #stock = :expectedStock';
    names['#stock'] = 'stock';
    values[':expectedStock'] = expectedStock;
  }
  const pk = `PRODUCT#${id}`;
  try {
    await ctx.db.send(new UpdateCommand({ TableName: ctx.table, Key: { pk }, UpdateExpression: `SET ${assignments.join(', ')}`, ConditionExpression: condition, ExpressionAttributeNames: names, ExpressionAttributeValues: values }));
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException') throw error;
    if (!(await getItem(ctx, pk))) throw new ApiError(404, 'Producto no encontrado');
    throw new ApiError(409, 'El inventario cambió; actualiza y vuelve a intentarlo');
  }
  const saved = await getItem(ctx, pk);
  if (!saved) throw new Error('Product update unavailable');
  return publicProduct(saved);
}

export function publicProduct(product) {
  const result = {};
  for (const key of ['id', 'name', 'brand', 'category', 'description', 'price', 'stock', 'specs', 'image', 'badge']) if (product[key] !== undefined) result[key] = product[key];
  return result;
}
export async function listProducts(ctx) {
  const items = [];
  let cursor;
  do {
    const page = await ctx.db.send(new ScanCommand({ TableName: ctx.table, ConsistentRead: true, FilterExpression: 'begins_with(pk, :prefix) AND attribute_not_exists(imagePending)', ExpressionAttributeValues: { ':prefix': 'PRODUCT#' }, ...(cursor ? { ExclusiveStartKey: cursor } : {}) }));
    items.push(...(page.Items || []).map(publicProduct));
    cursor = page.LastEvaluatedKey;
  } while (cursor);
  const order = new Map(seeds.map((p, index) => [p.id, index]));
  return items.sort((a, b) => (order.get(a.id) ?? seeds.length) - (order.get(b.id) ?? seeds.length) || a.id.localeCompare(b.id));
}
