import express from 'express';
import { registerAdminRoutes } from './admin.mjs';
import { registerDiscountRoutes } from './discounts.mjs';
import { listProducts } from './products.mjs';
import { fileURLToPath } from 'node:url';
import { resolve, extname } from 'node:path';
import { existsSync } from 'node:fs';
export { startWorker, dispatchOnce, consumeOnce } from './worker.mjs';
import { createOrder, ApiError, getItem, publicOrder } from './orders.mjs';
import { timingSafeEqual } from 'node:crypto';
import { DynamoDBClient, CreateTableCommand, DescribeTableCommand, DeleteTableCommand, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { products, illustration } from './catalog.mjs';
import { PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { S3Client, CreateBucketCommand, HeadBucketCommand, DeleteBucketCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { SQSClient, CreateQueueCommand, GetQueueUrlCommand, GetQueueAttributesCommand, DeleteQueueCommand } from '@aws-sdk/client-sqs';

export function createContext({ prefix = process.env.NEXUS_RESOURCE_PREFIX || 'nexus-dev-', endpoint = 'http://127.0.0.1:4566', infrastructureMode = process.env.NEXUS_INFRA_MODE || 'bootstrap' } = {}) {
  if (!['bootstrap', 'terraform'].includes(infrastructureMode)) throw new Error('Unknown infrastructure mode; use bootstrap or terraform');
  if (!/^nexus-(dev-|test-)[a-z0-9-]*$/.test(prefix)) throw new Error('Use dedicated nexus-dev- or nexus-test- resources');
  const target = new URL(endpoint);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) || target.protocol !== 'http:' || target.username || target.password || target.pathname !== '/' || target.search || target.hash) throw new Error('Only localhost LocalStack endpoints are permitted');
  const config = { endpoint, region: 'us-east-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, maxAttempts: 2, requestHandler: { connectionTimeout: 1000, requestTimeout: 5000, throwOnRequestTimeout: true } };
  const ddb = new DynamoDBClient(config);
  return { prefix, endpoint, infrastructureMode, table: `${prefix}store`, bucket: `${prefix}assets`, queueName: `${prefix}orders`, ddb, db: DynamoDBDocumentClient.from(ddb), s3: new S3Client({ ...config, forcePathStyle: true }), sqs: new SQSClient({ ...config, useQueueUrlAsEndpoint: false }) };
}
export async function bootstrap(ctx) {
  let createdQueue;
  if (ctx.infrastructureMode === 'terraform') {
    // Terraform owns resource lifecycle. Missing resources are errors, never auto-created.
    const [{ Table: table }] = await Promise.all([ctx.ddb.send(new DescribeTableCommand({ TableName: ctx.table })), ctx.s3.send(new HeadBucketCommand({ Bucket: ctx.bucket }))]);
    const keyIs = (keys, hash, range) => Array.isArray(keys) && keys.length === (range ? 2 : 1) && keys.some(k => k.AttributeName === hash && k.KeyType === 'HASH') && (!range || keys.some(k => k.AttributeName === range && k.KeyType === 'RANGE'));
    const outbox = table.GlobalSecondaryIndexes?.find(index => index.IndexName === 'outbox');
    if (table.TableStatus !== 'ACTIVE' || !keyIs(table.KeySchema, 'pk') || !['pk', 'kind'].every(name => table.AttributeDefinitions?.some(attr => attr.AttributeName === name && attr.AttributeType === 'S')) || !outbox || outbox.IndexStatus !== 'ACTIVE' || !keyIs(outbox.KeySchema, 'kind', 'pk') || outbox.Projection?.ProjectionType !== 'ALL') throw new Error('Terraform table schema must include pk and the active outbox index');
    createdQueue = await ctx.sqs.send(new GetQueueUrlCommand({ QueueName: ctx.queueName }));
  } else {
    try { await ctx.ddb.send(new CreateTableCommand({ TableName: ctx.table, BillingMode: 'PAY_PER_REQUEST', KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }], AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'kind', AttributeType: 'S' }], GlobalSecondaryIndexes: [{ IndexName: 'outbox', KeySchema: [{ AttributeName: 'kind', KeyType: 'HASH' }, { AttributeName: 'pk', KeyType: 'RANGE' }], Projection: { ProjectionType: 'ALL' } }] })); }
    catch (e) { if (e.name !== 'ResourceInUseException') throw e; }
    await waitUntilTableExists({ client: ctx.ddb, maxWaitTime: 30 }, { TableName: ctx.table });
    await ctx.s3.send(new CreateBucketCommand({ Bucket: ctx.bucket }));
    createdQueue = await ctx.sqs.send(new CreateQueueCommand({ QueueName: ctx.queueName, Attributes: { VisibilityTimeout: '15', MessageRetentionPeriod: '345600' } }));
  }
  // Use only the returned path, never its origin. The SDK is also pinned to the local endpoint.
  const returned = new URL(createdQueue.QueueUrl);
  if (!new RegExp(`^/\\d{12}/${ctx.queueName}$`).test(returned.pathname)) throw new Error('Unexpected LocalStack queue path');
  ctx.queueUrl = `${new URL(ctx.endpoint).origin}${returned.pathname}`;
  ctx.ownedQueueUrl = ctx.queueUrl;
  if (ctx.infrastructureMode === 'terraform') {
    const { Attributes: attributes } = await ctx.sqs.send(new GetQueueAttributesCommand({ QueueUrl: ctx.queueUrl, AttributeNames: ['VisibilityTimeout', 'MessageRetentionPeriod'] }));
    if (attributes.VisibilityTimeout !== '15' || attributes.MessageRetentionPeriod !== '345600') throw new Error('Terraform queue settings must match the application contract');
  }
  for (const product of products) {
    const { shape, color, ...publicProduct } = product;
    try { await ctx.db.send(new PutCommand({ TableName: ctx.table, Item: { pk: `PRODUCT#${product.id}`, ...publicProduct }, ConditionExpression: 'attribute_not_exists(pk)' })); }
    catch (e) { if (e.name !== 'ConditionalCheckFailedException') throw e; }
    await ctx.s3.send(new PutObjectCommand({ Bucket: ctx.bucket, Key: `${product.id}.svg`, ContentType: 'image/svg+xml; charset=utf-8', Body: illustration(product) }));
  }
  return ctx;
}
export function closeContext(ctx) { ctx.ddb.destroy(); ctx.s3.destroy(); ctx.sqs.destroy(); }
export async function cleanup(ctx) {
  if (!/^nexus-test-/.test(ctx.prefix)) throw new Error('Cleanup is restricted to test-owned resources');
  try { const objects = await ctx.s3.send(new ListObjectsV2Command({ Bucket: ctx.bucket })); if (objects.Contents?.length) await ctx.s3.send(new DeleteObjectsCommand({ Bucket: ctx.bucket, Delete: { Objects: objects.Contents.map(o => ({ Key: o.Key })) } })); await ctx.s3.send(new DeleteBucketCommand({ Bucket: ctx.bucket })); } catch (e) { if (!['NoSuchBucket', 'NotFound'].includes(e.name)) throw e; }
  if (ctx.ownedQueueUrl || ctx.queueUrl) {
    try { await ctx.sqs.send(new DeleteQueueCommand({ QueueUrl: ctx.ownedQueueUrl || ctx.queueUrl })); }
    catch (e) { if (!['QueueDoesNotExist', 'AWS.SimpleQueueService.NonExistentQueue'].includes(e.name)) throw e; }
  }
  try { await ctx.ddb.send(new DeleteTableCommand({ TableName: ctx.table })); } catch (e) { if (e.name !== 'ResourceNotFoundException') throw e; }
}
export function createApp(ctx, { distDir = fileURLToPath(new URL('../dist/', import.meta.url)) } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Set before parsing so malformed/oversized JSON errors cannot be cached.
  app.use('/api/admin', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use(express.json({ limit: '24kb' }));
  app.get('/api/health', async (req, res) => {
    try {
      await Promise.all([ctx.ddb.send(new DescribeTableCommand({ TableName: ctx.table })), ctx.s3.send(new HeadBucketCommand({ Bucket: ctx.bucket })), ctx.sqs.send(new GetQueueAttributesCommand({ QueueUrl: ctx.queueUrl, AttributeNames: ['QueueArn'] }))]);
      res.json({ ok: true, mode: 'localstack', services: { dynamodb: 'ok', s3: 'ok', sqs: 'ok' } });
    } catch { res.status(503).json({ ok: false, error: 'Dependencia local no disponible' }); }
  });
  app.get('/api/products', async (req, res) => {
    try {
      res.json({ products: await listProducts(ctx) });
    } catch { res.status(503).json({ error: 'Catálogo no disponible' }); }
  });
  app.get('/api/images/:key', async (req, res) => {
    if (!/^[a-z0-9-]{1,60}\.svg$/.test(req.params.key)) return res.status(404).json({ error: 'Imagen no encontrada' });
    try {
      const product = await getItem(ctx, `PRODUCT#${req.params.key.slice(0, -4)}`);
      if (!product || product.imagePending) return res.status(404).json({ error: 'Imagen no encontrada' });
      const result = await ctx.s3.send(new GetObjectCommand({ Bucket: ctx.bucket, Key: req.params.key }));
      res.set({ 'Content-Type': 'image/svg+xml; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=3600', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      result.Body.on('error', () => res.destroy());
      result.Body.pipe(res);
    } catch (e) { res.status(e.name === 'NoSuchKey' ? 404 : 503).json({ error: 'Imagen no disponible' }); }
  });
  app.get('/api/orders/:id', async (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    try {
      if (!/^[a-f0-9-]{36}$/.test(req.params.id) || typeof req.query.token !== 'string' || !/^[a-f0-9]{64}$/.test(req.query.token)) throw new ApiError(404, 'Pedido no encontrado');
      const order = await getItem(ctx, `ORDER#${req.params.id}`);
      if (!order || !timingSafeEqual(Buffer.from(order.trackingToken), Buffer.from(req.query.token))) throw new ApiError(404, 'Pedido no encontrado');
      res.json({ order: publicOrder(order) });
    } catch (e) { next(e); }
  });
  app.post('/api/orders', async (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    try { res.status(201).json({ order: await createOrder(ctx, req.body) }); } catch (e) { next(e); }
  });
  const security = registerAdminRoutes(app, ctx);
  registerDiscountRoutes(app, ctx, security);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));
  if (distDir && existsSync(resolve(distDir, 'index.html'))) {
    app.use(express.static(resolve(distDir), { dotfiles: 'deny', index: 'index.html', redirect: false, setHeaders: res => res.setHeader('X-Content-Type-Options', 'nosniff') }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || extname(req.path) || req.path.split('/').some(part => part.startsWith('.')) || !req.accepts('html')) return next();
      res.sendFile('index.html', { root: resolve(distDir), dotfiles: 'deny' });
    });
  }
  app.use((req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (['entity.parse.failed', 'entity.too.large', 'charset.unsupported', 'encoding.unsupported'].includes(err.type)) return res.status(400).json({ error: 'JSON inválido o cuerpo demasiado grande' });
    res.status(err instanceof ApiError ? err.status : 503).json({ error: err instanceof ApiError ? err.message : 'Dependencia local no disponible' });
  });
  return app;
}
