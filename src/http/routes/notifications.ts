import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../../container.js';
import { route } from '../request.js';
import { currentUser, requireAuth } from '../middleware/authenticate.js';

const historyQuery = z.object({
  since: z.string().regex(/^[0-9a-f]{16}$/).optional(),
  before: z.string().regex(/^[0-9a-f]{16}$/).optional(),
  limit: z.coerce.number().int().positive().max(200).optional(),
  unreadOnly: z.enum(['true', 'false']).optional(),
  teamCode: z.string().optional(),
});

const readBody = z.object({ ids: z.array(z.string()).min(1) });

export function notificationRoutes(container: Container): Router {
  const router = Router();
  router.use(requireAuth(container.auth));

  router.get(
    '/',
    route(async (req, res) => {
      const query = historyQuery.parse(req.query);
      res.json(
        await container.notifications.history(currentUser(req).id, {
          ...query,
          unreadOnly: query.unreadOnly === 'true',
        }),
      );
    }),
  );

  router.post(
    '/read',
    route(async (req, res) => {
      const user = currentUser(req);
      const { ids } = readBody.parse(req.body);
      const updated = await container.notifications.markRead(user.id, ids);
      res.json({ updated, unreadCount: await container.notifications.unreadCount(user.id) });
    }),
  );

  router.post(
    '/read-all',
    route(async (req, res) => {
      res.json({ updated: await container.notifications.markAllRead(currentUser(req).id) });
    }),
  );

  router.delete(
    '/',
    route(async (req, res) => {
      res.json({ deleted: await container.notifications.clear(currentUser(req).id) });
    }),
  );

  return router;
}
