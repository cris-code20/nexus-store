import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as backend from '../server/app.mjs';
import { getItem } from '../server/orders.mjs';
import * as smoke from '../scripts/verify-terraform.mjs';
import { ListObjectsV2Command, HeadBucketCommand } from '@aws-sdk/client-s3';
import { DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { spawnSync } from 'node:child_process';

test('the smoke CLI fails closed when managed mode is not explicitly selected', () => {
  const result = spawnSync(process.execPath, ['scripts/verify-terraform.mjs'], { cwd: new URL('..', import.meta.url), env: { ...process.env, NEXUS_RESOURCE_PREFIX: 'nexus-test-cli-', NEXUS_INFRA_MODE: 'bootstrap' }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Terraform mode/);
});

test('explicit smoke asset cleanup empties only a test bucket and leaves resource lifecycle to Terraform', async t => {
  assert.equal(typeof smoke.emptySmokeAssets, 'function', 'a scope-guarded asset cleanup is required');
  const ctx = backend.createContext({ prefix: `nexus-test-smoke-${randomUUID()}-`, infrastructureMode: 'bootstrap' });
  for (const client of [ctx.ddb, ctx.s3, ctx.sqs]) client.config.requestHandler.updateHttpClientConfig('requestTimeout', 20000);
  t.after(async () => { try { await backend.cleanup(ctx); } finally { backend.closeContext(ctx); } });
  await backend.bootstrap(ctx);
  const result = await smoke.emptySmokeAssets({ prefix: ctx.prefix, infrastructureMode: 'terraform', endpoint: ctx.endpoint });
  assert.equal(result.deletedObjects, 10);
  assert.equal((await ctx.s3.send(new ListObjectsV2Command({ Bucket: ctx.bucket }))).Contents?.length || 0, 0);
  await ctx.s3.send(new HeadBucketCommand({ Bucket: ctx.bucket }));
  assert.equal((await ctx.ddb.send(new DescribeTableCommand({ TableName: ctx.table }))).Table.TableStatus, 'ACTIVE');
});

test('Terraform smoke verifies persisted checkout, idempotency and SQS against pre-existing resources', async t => {
  assert.equal(typeof smoke.verifyTerraformEnvironment, 'function', 'a real smoke runner is required');
  const ctx = backend.createContext({ prefix: `nexus-test-smoke-${randomUUID()}-`, infrastructureMode: 'bootstrap' });
  for (const client of [ctx.ddb, ctx.s3, ctx.sqs]) client.config.requestHandler.updateHttpClientConfig('requestTimeout', 20000);
  t.after(async () => { try { await backend.cleanup(ctx); } finally { backend.closeContext(ctx); } });
  await backend.bootstrap(ctx);
  const report = await smoke.verifyTerraformEnvironment({ prefix: ctx.prefix, infrastructureMode: 'terraform', endpoint: ctx.endpoint });
  assert.equal(report.ok, true);
  assert.equal(report.prefix, ctx.prefix);
  assert.equal(report.order.status, 'confirmed');
  const saved = await getItem(ctx, `ORDER#${report.order.id}`);
  assert.equal(saved.total, report.order.total);
  assert.equal(saved.status, 'confirmed');
  assert.equal(JSON.stringify(report).includes(saved.trackingToken), false);
});

test('Terraform smoke requires an explicitly selected test environment before any writes or cleanup', async () => {
  let smoke;
  try { smoke = await import('../scripts/verify-terraform.mjs'); } catch { /* Tracer bullet: the runner does not exist yet. */ }
  assert.equal(typeof smoke?.assertTestScope, 'function', 'an explicit smoke scope guard is required');
  assert.throws(() => smoke.assertTestScope({ prefix: 'nexus-dev-', infrastructureMode: 'terraform' }), /test/i);
  assert.throws(() => smoke.assertTestScope({ prefix: 'nexus-test-ci-', infrastructureMode: 'bootstrap' }), /terraform/i);
  assert.throws(() => smoke.assertTestScope({ prefix: undefined, infrastructureMode: 'terraform' }), /test/i);
  assert.doesNotThrow(() => smoke.assertTestScope({ prefix: 'nexus-test-ci-', infrastructureMode: 'terraform' }));
});
