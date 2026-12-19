import { Router } from 'express';
import type { Container } from '../../container.js';
import { route } from '../request.js';
import { requireAuth } from '../middleware/authenticate.js';

/**
 * Pipeline telemetry for the console. Aggregate counters only — no document
 * contents and nothing scoped to another user — so any signed-in client may
 * read it. Administrator-only internals stay behind `/api/admin/stats`.
 */
export function metricsRoutes(container: Container): Router {
  const router = Router();
  router.use(requireAuth(container.auth));

  router.get(
    '/',
    route(async (_req, res) => {
      const watcher = container.watcher.status;
      res.json({
        ...container.metrics.snapshot(),
        stream: {
          state: watcher.state,
          processed: watcher.processed,
          skippedByShard: watcher.skipped,
          clock: watcher.hlc,
          snapshotCache: watcher.cache,
        },
        routing: {
          teams: container.registry.teamCount,
          subscribers: container.registry.userCount,
          pathEntries: container.registry.entryCount,
          ...container.registrySync.status,
        },
        transport: {
          sockets: container.hub.connectionCount,
          onlineUsers: container.hub.onlineUserCount,
        },
        shard: { index: container.shard.index, count: container.shard.count },
      });
    }),
  );

  return router;
}
