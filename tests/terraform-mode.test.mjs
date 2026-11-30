import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createContext, closeContext, bootstrap, cleanup } from '../server/app.mjs';
import { DescribeTableCommand, CreateTableCommand } from '@aws-sdk/client-dynamodb';
import { HeadBucketCommand, CreateBucketCommand } from '@aws-sdk/client-s3';
import { GetQueueUrlCommand, CreateQueueCommand, SetQueueAttributesCommand } from '@aws-sdk/client-sqs';
import { GetCommand, UpdateCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';

test('Terraform mode seeds missing application data while preserving edited prices and inventory', async t => {
  const ctx = createContext({ prefix: `nexus-test-mode-${randomUUID()}-`, infrastructureMode: 'bootstrap' });
  for (const client of [ctx.ddb, ctx.s3, ctx.sqs]) client.config.requestHandler.updateHttpClientConfig('requestTimeout', 20000);
  t.after(async () => { try { await cleanup(ctx); } finally { closeContext(ctx); } });
  await bootstrap(ctx);
  await ctx.db.send(new UpdateCommand({ TableName: ctx.table, Key: { pk: 'PRODUCT#mouse-drift' }, UpdateExpression: 'SET price = :price, stock = :stock', ExpressionAttributeValues: { ':price': 123450, ':stock': 7 } }));
  await ctx.db.send(new DeleteCommand({ TableName: ctx.table, Key: { pk: 'PRODUCT#cpu-nova' } }));
  ctx.infrastructureMode = 'terraform';
  await bootstrap(ctx);
  const { Item: mouse } = await ctx.db.send(new GetCommand({ TableName: ctx.table, Key: { pk: 'PRODUCT#mouse-drift' }, ConsistentRead: true }));
  assert.equal(mouse.price, 123450);
  assert.equal(mouse.stock, 7);
  assert.ok((await ctx.db.send(new GetCommand({ TableName: ctx.table, Key: { pk: 'PRODUCT#cpu-nova' }, ConsistentRead: true }))).Item);
});

test('Terraform mode rejects incompatible queue settings instead of overwriting them', async t => {
  const ctx = createContext({ prefix: `nexus-test-mode-${randomUUID()}-`, infrastructureMode: 'bootstrap' });
  for (const client of [ctx.ddb, ctx.s3, ctx.sqs]) client.config.requestHandler.updateHttpClientConfig('requestTimeout', 20000);
  t.after(async () => { try { await cleanup(ctx); } finally { closeContext(ctx); } });
  await bootstrap(ctx);
  await ctx.sqs.send(new SetQueueAttributesCommand({ QueueUrl: ctx.queueUrl, Attributes: { VisibilityTimeout: '30' } }));
  ctx.infrastructureMode = 'terraform';
  await assert.rejects(() => bootstrap(ctx), /queue|cola/i);
});

test('Terraform mode rejects an incompatible table instead of silently seeding the wrong schema', async t => {
  const ctx = createContext({ prefix: `nexus-test-mode-${randomUUID()}-`, infrastructureMode: 'terraform' });
  for (const client of [ctx.ddb, ctx.s3, ctx.sqs]) client.config.requestHandler.updateHttpClientConfig('requestTimeout', 20000);
  t.after(async () => { try { await cleanup(ctx); } finally { closeContext(ctx); } });
  await ctx.ddb.send(new CreateTableCommand({ TableName: ctx.table, BillingMode: 'PAY_PER_REQUEST', KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }], AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }] }));
  await ctx.s3.send(new CreateBucketCommand({ Bucket: ctx.bucket }));
  const queue = await ctx.sqs.send(new CreateQueueCommand({ QueueName: ctx.queueName, Attributes: { VisibilityTimeout: '15', MessageRetentionPeriod: '345600' } }));
  ctx.ownedQueueUrl = new URL(queue.QueueUrl).pathname;
  ctx.ownedQueueUrl = `${ctx.endpoint}${ctx.ownedQueueUrl}`;
  await assert.rejects(() => bootstrap(ctx), /schema|outbox|esquema/i);
});

test('Terraform mode refuses missing infrastructure without creating or seeding resources', async t => {
  const ctx = createContext({ prefix: `nexus-test-mode-${randomUUID()}-`, infrastructureMode: 'terraform' });
  for (const client of [ctx.ddb, ctx.s3, ctx.sqs]) client.config.requestHandler.updateHttpClientConfig('requestTimeout', 20000);
  t.after(async () => { try { await cleanup(ctx); } finally { closeContext(ctx); } });
  await assert.rejects(() => bootstrap(ctx));
  await assert.rejects(() => ctx.ddb.send(new DescribeTableCommand({ TableName: ctx.table })), { name: 'ResourceNotFoundException' });
  await assert.rejects(() => ctx.s3.send(new HeadBucketCommand({ Bucket: ctx.bucket })));
  await assert.rejects(() => ctx.sqs.send(new GetQueueUrlCommand({ QueueName: ctx.queueName })));
});

test('context exposes an explicit Terraform mode and validates the environment resource prefix', () => {
  const ctx = createContext({ prefix: 'nexus-test-mode-', infrastructureMode: 'terraform' });
  try { assert.equal(ctx.infrastructureMode, 'terraform'); } finally { closeContext(ctx); }
  assert.throws(() => createContext({ infrastructureMode: 'real-aws' }), /mode|modo/i);
  const before = process.env.NEXUS_RESOURCE_PREFIX;
  const modeBefore = process.env.NEXUS_INFRA_MODE;
  try {
    process.env.NEXUS_RESOURCE_PREFIX = 'nexus-test-environment-';
    process.env.NEXUS_INFRA_MODE = 'terraform';
    const env = createContext();
    try { assert.equal(env.prefix, 'nexus-test-environment-'); assert.equal(env.infrastructureMode, 'terraform'); } finally { closeContext(env); }
    process.env.NEXUS_RESOURCE_PREFIX = 'unrelated-prod-';
    assert.throws(() => createContext(), /dedicated|nexus/);
  } finally {
    if (before === undefined) delete process.env.NEXUS_RESOURCE_PREFIX; else process.env.NEXUS_RESOURCE_PREFIX = before;
    if (modeBefore === undefined) delete process.env.NEXUS_INFRA_MODE; else process.env.NEXUS_INFRA_MODE = modeBefore;
  }
});
