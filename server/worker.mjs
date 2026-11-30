import { QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SendMessageCommand, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
import { getItem } from './orders.mjs';

export async function dispatchOnce(ctx) {
  const pending = await ctx.db.send(new QueryCommand({ TableName: ctx.table, IndexName: 'outbox', KeyConditionExpression: '#kind = :pending', ExpressionAttributeNames: { '#kind': 'kind' }, ExpressionAttributeValues: { ':pending': 'OUTBOX' }, Limit: 25 }));
  let sent = 0;
  for (const entry of pending.Items || []) {
    await ctx.sqs.send(new SendMessageCommand({ QueueUrl: ctx.queueUrl, MessageBody: JSON.stringify({ type: 'order.received', orderId: entry.orderId }) }));
    // A crash after send and before mark can redeliver; the consumer is idempotent.
    await ctx.db.send(new UpdateCommand({ TableName: ctx.table, Key: { pk: entry.pk }, UpdateExpression: 'SET sentAt = :now REMOVE #kind', ExpressionAttributeNames: { '#kind': 'kind' }, ExpressionAttributeValues: { ':now': new Date().toISOString() }, ConditionExpression: 'attribute_exists(pk)' }));
    sent++;
  }
  return sent;
}

export async function consumeOnce(ctx) {
  const result = await ctx.sqs.send(new ReceiveMessageCommand({ QueueUrl: ctx.queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 0, VisibilityTimeout: 15 }));
  let processed = 0;
  for (const message of result.Messages || []) {
    let event;
    try { event = JSON.parse(message.Body); } catch { continue; }
    if (event.type !== 'order.received' || !/^[a-f0-9-]{36}$/.test(event.orderId)) continue;
    const outbox = await getItem(ctx, `OUTBOX#${event.orderId}`);
    if (outbox?.orderId !== event.orderId) continue;
    try {
      await ctx.db.send(new UpdateCommand({ TableName: ctx.table, Key: { pk: `ORDER#${event.orderId}` }, UpdateExpression: 'SET #status = :confirmed, confirmedAt = :now', ConditionExpression: 'attribute_exists(pk) AND #status = :received', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':received': 'received', ':confirmed': 'confirmed', ':now': new Date().toISOString() } }));
    } catch (error) {
      if (error.name !== 'ConditionalCheckFailedException') throw error;
      const existing = await getItem(ctx, `ORDER#${event.orderId}`);
      if (existing?.status !== 'confirmed') throw error;
    }
    // Never acknowledge until the DB write (or a consistent confirmed read) succeeds.
    await ctx.sqs.send(new DeleteMessageCommand({ QueueUrl: ctx.queueUrl, ReceiptHandle: message.ReceiptHandle }));
    processed++;
  }
  return processed;
}

export function startWorker(ctx, { intervalMs = 500 } = {}) {
  let stopped = false;
  let timer;
  let wake;
  let lastError = null;
  const done = (async () => {
    while (!stopped) {
      try { await dispatchOnce(ctx); await consumeOnce(ctx); lastError = null; }
      catch { lastError = 'Dependencia local no disponible; se reintentará'; }
      if (!stopped) await new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, intervalMs); });
    }
  })();
  return { get lastError() { return lastError; }, async close() { stopped = true; clearTimeout(timer); wake?.(); await done; } };
}
