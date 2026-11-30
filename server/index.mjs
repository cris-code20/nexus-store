import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createContext, bootstrap, createApp, startWorker, closeContext } from './app.mjs';

export async function startServer({ ctx = createContext(), port = 4310, workerIntervalMs = 500 } = {}) {
  let server;
  try {
    await bootstrap(ctx);
    const app = createApp(ctx);
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(port, '127.0.0.1', () => resolve(listener));
      listener.once('error', reject);
    });
    const worker = startWorker(ctx, { intervalMs: workerIntervalMs });
    let closing;
    const close = () => closing ||= (async () => {
      await worker.close();
      await new Promise(resolve => server.close(resolve));
      closeContext(ctx);
    })();
    return { app, ctx, server, worker, close };
  } catch (error) {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    closeContext(ctx);
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const runtime = await startServer();
    console.log('NEXUS local API: http://127.0.0.1:4310 (LocalStack only, demo; no real payments)');
    const stop = () => runtime.close().catch(() => { process.exitCode = 1; });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch {
    console.error('NEXUS could not start: verify LocalStack at http://127.0.0.1:4566. No success was simulated.');
    process.exitCode = 1;
  }
}
