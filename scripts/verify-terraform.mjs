import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createContext, closeContext } from '../server/app.mjs';
import { startServer } from '../server/index.mjs';
import { getItem } from '../server/orders.mjs';
import { ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';

export async function emptySmokeAssets(settings) {
  assertTestScope(settings);
  const ctx = createContext(settings);
  let deletedObjects = 0;
  try {
    for (let page = 0; page < 1000; page++) {
      const result = await ctx.s3.send(new ListObjectsV2Command({ Bucket: ctx.bucket, MaxKeys: 1000 }));
      if (!result.Contents?.length) return { bucket: ctx.bucket, deletedObjects, empty: true };
      const removed = await ctx.s3.send(new DeleteObjectsCommand({ Bucket: ctx.bucket, Delete: { Objects: result.Contents.map(({ Key }) => ({ Key })) } }));
      if (removed.Errors?.length) throw new Error('Some test assets could not be deleted; Terraform resources remain untouched');
      deletedObjects += result.Contents.length;
    }
    throw new Error('Refusing unbounded test-bucket cleanup');
  } catch (error) {
    if (['NoSuchBucket', 'NotFound'].includes(error.name)) return { bucket: ctx.bucket, deletedObjects, absent: true };
    throw error;
  } finally { closeContext(ctx); }
}

export async function verifyTerraformEnvironment(settings) {
  assertTestScope(settings);
  const ctx = createContext(settings);
  let runtime;
  try {
    runtime = await startServer({ ctx, port: 0, workerIntervalMs: 250 });
    const base = `http://127.0.0.1:${runtime.server.address().port}`;
    const request = (path, options = {}) => fetch(base + path, { ...options, signal: AbortSignal.timeout(20000) });
    const health = await request('/api/health');
    assert.equal(health.status, 200, 'Terraform resources must pass the actual application health check');
    assert.equal((await health.json()).ok, true);
    const catalog = await request('/api/products');
    assert.equal(catalog.status, 200);
    const { products } = await catalog.json();
    const selected = products.find(p => p.stock > 0);
    assert.ok(selected, 'The Terraform test environment must contain a purchasable demo product');
    const image = await request(selected.image);
    assert.equal(image.status, 200);
    assert.match(image.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(await image.text(), /<svg/);
    const payload = { customer: { name: 'Terraform Smoke', email: 'terraform@example.test', address: 'Calle de Laboratorio 123', city: 'Ciudad Demo' }, items: [{ productId: selected.id, quantity: 1 }], idempotencyKey: randomUUID() };
    const submit = () => request('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const response = await submit();
    assert.equal(response.status, 201, 'An actual order must be accepted');
    const { order } = await response.json();
    assert.equal(order.total, selected.price);
    const retry = await submit();
    assert.equal(retry.status, 201);
    assert.equal((await retry.json()).order.id, order.id, 'Identical retry must return the same order');
    let saved;
    const deadline = Date.now() + 30000;
    do {
      saved = await getItem(ctx, `ORDER#${order.id}`);
      if (saved?.status === 'confirmed') break;
      await new Promise(resolve => setTimeout(resolve, 250));
    } while (Date.now() < deadline);
    assert.equal(saved?.status, 'confirmed', 'Real SQS processing must confirm the saved order');
    assert.equal(saved.total, selected.price);
    assert.equal((await getItem(ctx, `PRODUCT#${selected.id}`)).stock, selected.stock - 1);
    assert.ok((await getItem(ctx, `OUTBOX#${order.id}`)).sentAt, 'The durable outbox must have actually dispatched');
    return { ok: true, mode: 'terraform', prefix: ctx.prefix, resources: { table: ctx.table, bucket: ctx.bucket, queue: ctx.queueName }, checks: ['pre-existing resource schema', 'catalog in DynamoDB', 'SVG in S3', 'HTTP checkout', 'idempotent retry', 'persisted order and stock readback', 'SQS confirmation'], order: { id: order.id, status: saved.status, total: saved.total, currency: saved.currency } };
  } finally {
    if (runtime) await runtime.close(); else closeContext(ctx);
  }
}

export function assertTestScope(ctx) {
  if (ctx?.infrastructureMode !== 'terraform') throw new Error('Terraform mode must be explicitly selected for the smoke test');
  if (typeof ctx.prefix !== 'string' || !/^nexus-test-[a-z0-9-]+$/.test(ctx.prefix)) throw new Error('Smoke writes and asset cleanup are restricted to an explicit nexus-test- environment');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.slice(2).some(arg => arg !== '--cleanup-assets')) throw new Error('Usage: node scripts/verify-terraform.mjs [--cleanup-assets]');
    const settings = { prefix: process.env.NEXUS_RESOURCE_PREFIX, infrastructureMode: process.env.NEXUS_INFRA_MODE, endpoint: 'http://127.0.0.1:4566' };
    assertTestScope(settings);
    try {
      const report = await verifyTerraformEnvironment(settings);
      console.log(JSON.stringify(report, null, 2));
    } finally {
      // Explicit opt-in empties ONLY this test bucket; Terraform deletes resources.
      if (process.argv.includes('--cleanup-assets')) console.log(JSON.stringify({ assets: await emptySmokeAssets(settings) }, null, 2));
    }
  } catch (error) {
    console.error(`Terraform smoke failed: ${error.message}`);
    process.exitCode = 1;
  }
}
