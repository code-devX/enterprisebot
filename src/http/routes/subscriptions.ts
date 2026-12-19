import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../../container.js';
import { param, route } from '../request.js';
import { currentUser, requireAuth } from '../middleware/authenticate.js';

const subscribeBody = z.object({
  team: z.string().min(1),
  /** Dotted field paths, or `*` for every field on the document. */
  paths: z.array(z.string().min(1)).max(64).default(['*']),
});

export function subscriptionRoutes(container: Container): Router {
  const router = Router();
  router.use(requireAuth(container.auth));

  router.get(
    '/',
    route(async (req, res) => {
      res.json({ subscriptions: await container.subscriptions.listForUser(currentUser(req).id) });
    }),
  );

  router.post(
    '/',
    route(async (req, res) => {
      const { team, paths } = subscribeBody.parse(req.body);
      const subscription = await container.subscriptions.subscribe(currentUser(req).id, team, paths);
      res.status(201).json({ subscription });
    }),
  );

  router.delete(
    '/:team',
    route(async (req, res) => {
      await container.subscriptions.unsubscribe(currentUser(req).id, param(req, 'team'));
      res.status(204).end();
    }),
  );

  return router;
}
