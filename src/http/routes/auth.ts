import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../../container.js';
import { route } from '../request.js';
import { currentUser, requireAuth } from '../middleware/authenticate.js';

const credentials = z.object({
  email: z.string().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

const registration = credentials.extend({
  displayName: z.string().min(2).max(60),
});

export function authRoutes(container: Container): Router {
  const router = Router();

  router.post(
    '/register',
    route(async (req, res) => {
      const input = registration.parse(req.body);
      const result = await container.auth.register(input);
      res.status(201).json(result);
    }),
  );

  router.post(
    '/login',
    route(async (req, res) => {
      const { email, password } = credentials.parse(req.body);
      res.json(await container.auth.login(email, password));
    }),
  );

  router.get(
    '/me',
    requireAuth(container.auth),
    route(async (req, res) => {
      const user = currentUser(req);
      res.json({
        user,
        subscriptions: await container.subscriptions.listForUser(user.id),
        unreadCount: await container.notifications.unreadCount(user.id),
      });
    }),
  );

  return router;
}
