import { RingBuffer } from '../core/ring-buffer.js';
import { TokenBucket } from '../core/token-bucket.js';
import type { NotificationPayload } from '../domain/types.js';

export interface SocketLike {
  readonly id: string;
  emit(event: string, payload: unknown): void;
}

export interface HubOptions {
  bufferCapacity: number;
  rateBurst: number;
  rateRefillPerSecond: number;
  /** Called when a lagging connection has events evicted from its queue. */
  onDrop?: (userId: string, dropped: number) => void;
}

interface Connection {
  socket: SocketLike;
  userId: string;
  buffer: RingBuffer<NotificationPayload>;
  bucket: TokenBucket;
  flushTimer: NodeJS.Timeout | null;
  flushScheduled: boolean;
}

export const EVENTS = {
  notification: 'notification',
  resync: 'resync',
} as const;

/**
 * Tracks live sockets per user and pushes notifications to them under flow
 * control.
 *
 * Each connection owns a bounded ring buffer and a token bucket. The buffer caps
 * the memory a slow or stalled client can hold; the bucket caps how fast a hot
 * document can make the server write to that client. When the buffer overflows
 * the connection is marked lagged and told to resync - the durable notification
 * log is the recovery path, so a dropped in-memory event is never a lost
 * notification.
 *
 * A user with several open tabs has several connections, and all of them receive
 * the push, which is why the durable row is written once per user and keyed by
 * `(userId, eventId)` rather than per socket.
 */
export class ConnectionHub {
  private readonly byUser = new Map<string, Map<string, Connection>>();

  constructor(private readonly options: HubOptions) {}

  get connectionCount(): number {
    let total = 0;
    for (const sockets of this.byUser.values()) total += sockets.size;
    return total;
  }

  get onlineUserCount(): number {
    return this.byUser.size;
  }

  isOnline(userId: string): boolean {
    return this.byUser.has(userId);
  }

  add(userId: string, socket: SocketLike): void {
    const connection: Connection = {
      socket,
      userId,
      buffer: new RingBuffer<NotificationPayload>(this.options.bufferCapacity),
      bucket: new TokenBucket(this.options.rateBurst, this.options.rateRefillPerSecond),
      flushTimer: null,
      flushScheduled: false,
    };
    const sockets = this.byUser.get(userId);
    if (sockets) sockets.set(socket.id, connection);
    else this.byUser.set(userId, new Map([[socket.id, connection]]));
  }

  remove(userId: string, socketId: string): void {
    const sockets = this.byUser.get(userId);
    const connection = sockets?.get(socketId);
    if (connection?.flushTimer) clearTimeout(connection.flushTimer);
    sockets?.delete(socketId);
    if (sockets?.size === 0) this.byUser.delete(userId);
  }

  /** Queues a payload for every live connection of `userId`. */
  push(userId: string, payload: NotificationPayload): number {
    const sockets = this.byUser.get(userId);
    if (!sockets) return 0;
    for (const connection of sockets.values()) {
      connection.buffer.push(payload);
      this.scheduleFlush(connection);
    }
    return sockets.size;
  }

  /** Sends an out-of-band message to every connection of `userId`. */
  signal(userId: string, event: string, payload: unknown): void {
    for (const connection of this.byUser.get(userId)?.values() ?? []) {
      connection.socket.emit(event, payload);
    }
  }

  private scheduleFlush(connection: Connection): void {
    if (connection.flushScheduled) return;
    connection.flushScheduled = true;
    setImmediate(() => {
      connection.flushScheduled = false;
      this.flush(connection);
    });
  }

  private flush(connection: Connection): void {
    while (!connection.buffer.isEmpty) {
      if (!connection.bucket.tryRemove()) {
        this.deferFlush(connection, connection.bucket.retryAfterMs());
        return;
      }
      const payload = connection.buffer.shift();
      if (payload) connection.socket.emit(EVENTS.notification, payload);
    }

    if (connection.buffer.hasLagged) {
      const dropped = connection.buffer.acknowledgeLag();
      this.options.onDrop?.(connection.userId, dropped);
      connection.socket.emit(EVENTS.resync, {
        reason: 'buffer_overflow',
        dropped,
        message: 'Live feed fell behind; reload the notification history to catch up.',
      });
    }
  }

  private deferFlush(connection: Connection, delayMs: number): void {
    if (connection.flushTimer) return;
    connection.flushTimer = setTimeout(() => {
      connection.flushTimer = null;
      this.flush(connection);
    }, Math.max(1, delayMs));
    connection.flushTimer.unref?.();
  }
}
