import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../../container.js';
import { param, route } from '../request.js';
import { requireAdmin, requireAuth } from '../middleware/authenticate.js';

const squadMember = z.object({
  name: z.string().min(1),
  role: z.string().min(1),
  country: z.string().min(1),
});

const stats = z.object({
  played: z.number().int().nonnegative(),
  won: z.number().int().nonnegative(),
  lost: z.number().int().nonnegative(),
  points: z.number().int().nonnegative(),
  netRunRate: z.number(),
  position: z.number().int().positive(),
});

const createTeam = z.object({
  code: z.string().min(2).max(5).transform((value) => value.toUpperCase()),
  name: z.string().min(3),
  shortName: z.string().min(2),
  city: z.string().min(2),
  homeGround: z.string().min(2),
  captain: z.string().min(2),
  coach: z.string().min(2),
  titles: z.number().int().nonnegative(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  squad: z.array(squadMember).default([]),
  stats,
});

const patchTeam = z.record(z.string(), z.unknown()).refine((value) => Object.keys(value).length > 0, {
  message: 'Patch must contain at least one field',
});

const matchResult = z.object({
  outcome: z.enum(['win', 'loss']),
  netRunRateDelta: z.number().default(0),
});

export function adminRoutes(container: Container): Router {
  const router = Router();
  router.use(requireAuth(container.auth), requireAdmin);

  router.post(
    '/teams',
    route(async (req, res) => {
      res.status(201).json({ team: await container.teams.create(createTeam.parse(req.body)) });
    }),
  );

  /** Field-level write: only the supplied paths are `$set`, so only their subscribers wake. */
  router.patch(
    '/teams/:idOrCode',
    route(async (req, res) => {
      const patch = patchTeam.parse(req.body);
      res.json({ team: await container.teams.patch(param(req, 'idOrCode'), patch) });
    }),
  );

  /** Convenience write that advances several related stats in one atomic update. */
  router.post(
    '/teams/:idOrCode/match-result',
    route(async (req, res) => {
      const { outcome, netRunRateDelta } = matchResult.parse(req.body);
      const team = await container.teams.get(param(req, 'idOrCode'));
      const won = team.stats.won + (outcome === 'win' ? 1 : 0);
      const lost = team.stats.lost + (outcome === 'loss' ? 1 : 0);
      const updated = await container.teams.patch(team.code, {
        stats: {
          played: team.stats.played + 1,
          won,
          lost,
          points: won * 2,
          netRunRate: Number((team.stats.netRunRate + netRunRateDelta).toFixed(3)),
          position: team.stats.position,
        },
      });
      res.json({ team: updated });
    }),
  );

  router.delete(
    '/teams/:idOrCode',
    route(async (req, res) => {
      await container.teams.remove(param(req, 'idOrCode'));
      res.status(204).end();
    }),
  );

  router.get(
    '/stats',
    route(async (_req, res) => {
      res.json({
        watcher: container.watcher.status,
        delivery: container.delivery.stats,
        routing: {
          teams: container.registry.teamCount,
          users: container.registry.userCount,
          pathEntries: container.registry.entryCount,
          ...container.registrySync.status,
        },
        connections: {
          sockets: container.hub.connectionCount,
          onlineUsers: container.hub.onlineUserCount,
        },
      });
    }),
  );

  return router;
}
