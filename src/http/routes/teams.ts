import { Router } from 'express';
import type { Container } from '../../container.js';
import { param, route } from '../request.js';
import { requireAuth } from '../middleware/authenticate.js';

export function teamRoutes(container: Container): Router {
  const router = Router();
  router.use(requireAuth(container.auth));

  router.get(
    '/',
    route(async (_req, res) => {
      const [teams, audience] = await Promise.all([
        container.teams.list(),
        container.subscriptions.audience(),
      ]);
      res.json({
        teams: teams.map((team) => ({ ...team, subscribers: audience[team.code] ?? 0 })),
      });
    }),
  );

  router.get(
    '/fields',
    route(async (_req, res) => {
      res.json({ paths: await container.teams.subscribablePaths() });
    }),
  );

  router.get(
    '/:idOrCode',
    route(async (req, res) => {
      res.json({ team: await container.teams.get(param(req, 'idOrCode')) });
    }),
  );

  return router;
}
