import type { Server as HttpServer } from 'node:http';
import { Server as SocketServer, type Socket } from 'socket.io';
import { ConnectionHub, EVENTS } from './connection-hub.js';
import type { AuthService, AuthenticatedUser } from '../services/auth-service.js';
import type { NotificationService } from '../services/notification-service.js';
import type { SubscriptionService } from '../services/subscription-service.js';
import { createLogger } from '../util/logger.js';

const log = createLogger('socket');

const REPLAY_LIMIT = 100;

interface SocketData {
  user: AuthenticatedUser;
}

/**
 * Socket.IO transport in front of the connection hub.
 *
 * The handshake carries the same JWT the REST API uses, so a socket can never
 * outlive or outrank its session. Immediately after authenticating, the client
 * sends the hybrid clock stamp of the last notification it saw and the server
 * replays everything newer straight from the durable log - that single step is
 * what makes "log in later and still see what you missed" fall out of the design
 * rather than needing a separate catch-up mechanism.
 */
export class SocketGateway {
  private io: SocketServer | null = null;

  constructor(
    private readonly hub: ConnectionHub,
    private readonly auth: AuthService,
    private readonly notifications: NotificationService,
    private readonly subscriptions: SubscriptionService,
  ) {}

  attach(server: HttpServer): SocketServer {
    const io = new SocketServer(server, {
      cors: { origin: true, credentials: true },
      pingInterval: 20_000,
      pingTimeout: 10_000,
    });

    io.use((socket, next) => {
      const token = (socket.handshake.auth?.token as string | undefined) ?? '';
      if (!token) return next(new Error('Authentication token required'));
      try {
        (socket.data as SocketData).user = this.auth.verifyToken(token);
        next();
      } catch {
        next(new Error('Authentication token invalid'));
      }
    });

    io.on('connection', (socket) => void this.onConnection(socket));
    this.io = io;
    return io;
  }

  async close(): Promise<void> {
    await this.io?.close();
    this.io = null;
  }

  private async onConnection(socket: Socket): Promise<void> {
    const { user } = socket.data as SocketData;
    this.hub.add(user.id, socket);
    log.info('client connected', { user: user.email, socket: socket.id, live: this.hub.connectionCount });

    socket.on('sync', (payload: { since?: string } | undefined, ack?: (result: unknown) => void) => {
      void this.replay(socket, user, payload?.since).then((result) => ack?.(result));
    });

    socket.on('notification:read', (payload: { ids?: string[] } | undefined, ack?: (result: unknown) => void) => {
      void this.notifications
        .markRead(user.id, payload?.ids ?? [])
        .then(async (updated) => ack?.({ updated, unreadCount: await this.notifications.unreadCount(user.id) }))
        .catch((error: unknown) => ack?.({ error: error instanceof Error ? error.message : 'read failed' }));
    });

    socket.on('disconnect', (reason) => {
      this.hub.remove(user.id, socket.id);
      log.info('client disconnected', { user: user.email, reason, live: this.hub.connectionCount });
    });

    const [subscriptions, unreadCount] = await Promise.all([
      this.subscriptions.listForUser(user.id),
      this.notifications.unreadCount(user.id),
    ]);
    socket.emit('ready', { user, subscriptions, unreadCount, serverTime: new Date().toISOString() });
  }

  /** Streams everything newer than `since`, oldest first so client order matches arrival order. */
  private async replay(
    socket: Socket,
    user: AuthenticatedUser,
    since?: string,
  ): Promise<{ replayed: number; cursor: string | null; truncated: boolean }> {
    const page = await this.notifications.history(user.id, {
      ...(since ? { since } : { unreadOnly: true }),
      limit: REPLAY_LIMIT,
    });
    const ordered = [...page.items].reverse();
    for (const item of ordered) socket.emit(EVENTS.notification, item);

    if (page.hasMore) {
      socket.emit(EVENTS.resync, {
        reason: 'replay_truncated',
        dropped: 0,
        message: `More than ${REPLAY_LIMIT} notifications were missed; open history for the full list.`,
      });
    }

    log.info('replayed missed notifications', { user: user.email, count: ordered.length, since: since ?? 'unread' });
    return {
      replayed: ordered.length,
      cursor: ordered[ordered.length - 1]?.hlc ?? since ?? null,
      truncated: page.hasMore,
    };
  }
}
