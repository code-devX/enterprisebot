import { createServer } from 'node:http';
import { config } from './config/index.js';
import { createContainer } from './container.js';
import { createApp } from './app.js';
import { createLogger } from './util/logger.js';

const log = createLogger('server');

async function main(): Promise<void> {
  const container = await createContainer();
  const server = createServer(createApp(container));
  container.gateway.attach(server);

  await new Promise<void>((resolve) => server.listen(config.PORT, resolve));
  log.info('listening', {
    url: `http://localhost:${config.PORT}`,
    environment: config.NODE_ENV,
    shard: `${config.SHARD_INDEX + 1}/${config.SHARD_COUNT}`,
  });

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    log.info('shutting down', { signal });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await container.shutdown();
    process.exit(0);
  };

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => void shutdown(signal));
  }
}

main().catch((error: unknown) => {
  log.error('failed to start', { reason: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
