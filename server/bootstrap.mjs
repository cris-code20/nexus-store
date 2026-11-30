import { createContext, bootstrap, closeContext } from './app.mjs';
import { DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { BatchGetCommand } from '@aws-sdk/lib-dynamodb';
import { HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { GetQueueAttributesCommand } from '@aws-sdk/client-sqs';
import { products } from './catalog.mjs';

let ctx;
try {
  ctx = createContext({ prefix: process.env.NEXUS_PREFIX || 'nexus-dev-' });
  await bootstrap(ctx);
  const [table, catalog, objects, queue] = await Promise.all([
    ctx.ddb.send(new DescribeTableCommand({ TableName: ctx.table })),
    ctx.db.send(new BatchGetCommand({ RequestItems: { [ctx.table]: { Keys: products.map(p => ({ pk: `PRODUCT#${p.id}` })), ConsistentRead: true } } })),
    ctx.s3.send(new ListObjectsV2Command({ Bucket: ctx.bucket })),
    ctx.sqs.send(new GetQueueAttributesCommand({ QueueUrl: ctx.queueUrl, AttributeNames: ['QueueArn'] })),
  ]);
  const count = catalog.Responses[ctx.table].length;
  const keys = new Set((objects.Contents || []).map(o => o.Key));
  if (table.Table.TableStatus !== 'ACTIVE' || !table.Table.GlobalSecondaryIndexes?.some(i => i.IndexName === 'outbox' && i.IndexStatus === 'ACTIVE') || count !== products.length || catalog.UnprocessedKeys?.[ctx.table]?.Keys?.length || !products.every(p => keys.has(`${p.id}.svg`)) || !queue.Attributes.QueueArn) throw new Error('Readback mismatch');
  for (const p of products) {
    const metadata = await ctx.s3.send(new HeadObjectCommand({ Bucket: ctx.bucket, Key: `${p.id}.svg` }));
    if (!metadata.ContentType?.startsWith('image/svg+xml') || !metadata.ContentLength) throw new Error('SVG readback mismatch');
  }
  console.log(JSON.stringify({ ok: true, mode: 'localstack', table: ctx.table, bucket: ctx.bucket, queueUrl: ctx.queueUrl, products: count, images: products.length, services: { dynamodb: 'ok', s3: 'ok', sqs: 'ok' } }, null, 2));
} catch {
  console.error('Bootstrap failed: verify local dependencies and dedicated resource configuration. No success was simulated.');
  process.exitCode = 1;
} finally { if (ctx) closeContext(ctx); }
