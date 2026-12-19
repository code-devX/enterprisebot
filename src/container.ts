import { config } from './config/index.js';
import { connect, disconnect, type Repositories } from './db/client.js';
import { ensureSchema } from './db/indexes.js';
import { SubscriptionRegistry } from './realtime/subscription-registry.js';
import { RegistrySync } from './realtime/registry-sync.js';
import { ConnectionHub } from './realtime/connection-hub.js';
import { ChangeStreamWatcher } from './realtime/change-stream-watcher.js';
import { DeliveryEngine } from './realtime/delivery-engine.js';
import { SocketGateway } from './realtime/socket-gateway.js';
import { AuthService } from './services/auth-service.js';
import { TeamService } from './services/team-service.js';
import { SubscriptionService } from './services/subscription-service.js';
import { NotificationService } from './services/notification-service.js';
import { Metrics } from './observability/metrics.js';
import { createLogger } from './util/logger.js';

const log = createLogger('container');

export interface Container {
  repos: Repositories;
  metrics: Metrics;
  shard: { index: number; count: number };
  registry: SubscriptionRegistry;
  registrySync: RegistrySync;
  hub: ConnectionHub;
  watcher: ChangeStreamWatcher;
  delivery: DeliveryEngine;
  gateway: SocketGateway;
  auth: AuthService;
  teams: TeamService;
  subscriptions: SubscriptionService;
  notifications: NotificationService;
  shutdown: () => Promise<void>;
}

/**
 * Composition root. Builds every collaborator once, wires the change stream to
 * the delivery engine, and returns a handle that tears the whole graph down in
 * reverse order.
 */
export async function createContainer(): Promise<Container> {
  const repos = await connect();
  await ensureSchema(repos);

  const metrics = new Metrics();
  const registry = new SubscriptionRegistry();
  const registrySync = new RegistrySync(repos, registry);
  const hub = new ConnectionHub({
    bufferCapacity: config.SOCKET_BUFFER_CAPACITY,
    rateBurst: config.SOCKET_RATE_BURST,
    rateRefillPerSecond: config.SOCKET_RATE_REFILL,
    onDrop: (_userId, dropped) => metrics.recordDropped(dropped),
  });

  const auth = new AuthService(repos);
  const teams = new TeamService(repos);
  const subscriptions = new SubscriptionService(repos, registry, teams);
  const notifications = new NotificationService(repos);

  const delivery = new DeliveryEngine(repos, registry, hub, metrics);
  const watcher = new ChangeStreamWatcher(repos, {
    shardCount: config.SHARD_COUNT,
    shardIndex: config.SHARD_INDEX,
  });
  const gateway = new SocketGateway(hub, auth, notifications, subscriptions);

  watcher.on('change', (change, hlc: string) => {
    metrics.recordIngest();
    void delivery.deliver(change, hlc).catch((error: unknown) => {
      log.error('delivery failed', { reason: error instanceof Error ? error.message : String(error) });
    });
  });

  await registrySync.start();
  await watcher.start();

  return {
    repos,
    metrics,
    shard: { index: config.SHARD_INDEX, count: config.SHARD_COUNT },
    registry,
    registrySync,
    hub,
    watcher,
    delivery,
    gateway,
    auth,
    teams,
    subscriptions,
    notifications,
    shutdown: async () => {
      await gateway.close();
      await watcher.stop();
      await registrySync.stop();
      delivery.stop();
      await disconnect();
      log.info('shutdown complete');
    },
  };
}
