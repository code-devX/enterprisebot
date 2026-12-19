import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import type { Container } from './container.js';
import { authRoutes } from './http/routes/auth.js';
import { teamRoutes } from './http/routes/teams.js';
import { subscriptionRoutes } from './http/routes/subscriptions.js';
import { notificationRoutes } from './http/routes/notifications.js';
import { adminRoutes } from './http/routes/admin.js';
import { metricsRoutes } from './http/routes/metrics.js';
import { errorHandler, notFoundHandler } from './http/middleware/error-handler.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

export function createApp(container: Container): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: '1h' }));

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      watcher: container.watcher.status.state,
      onlineUsers: container.hub.onlineUserCount,
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  app.use('/api/auth', authRoutes(container));
  app.use('/api/teams', teamRoutes(container));
  app.use('/api/subscriptions', subscriptionRoutes(container));
  app.use('/api/notifications', notificationRoutes(container));
  app.use('/api/metrics', metricsRoutes(container));
  app.use('/api/admin', adminRoutes(container));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
