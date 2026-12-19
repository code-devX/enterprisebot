import { ObjectId, type Filter } from 'mongodb';
import type { Repositories } from '../db/client.js';
import type { NotificationDocument, NotificationPayload } from '../domain/types.js';
import { toPayload } from '../realtime/delivery-engine.js';
import { badRequest } from '../util/errors.js';

const MAX_PAGE_SIZE = 200;

export interface HistoryQuery {
  /** Return only notifications strictly newer than this hybrid clock stamp. */
  since?: string;
  /** Keyset cursor for paging backwards through history. */
  before?: string;
  limit?: number;
  unreadOnly?: boolean;
  teamCode?: string;
}

export interface HistoryPage {
  items: NotificationPayload[];
  unreadCount: number;
  cursor: string | null;
  hasMore: boolean;
}

/**
 * Read side of the notification log. This is what makes the offline requirement
 * work: the live socket is an optimisation, and this collection is the record.
 *
 * Paging is keyset based on the hybrid clock stamp rather than `skip`, so page N
 * costs the same as page 1 and no row is duplicated or missed when new events
 * arrive mid-scroll.
 */
export class NotificationService {
  constructor(private readonly repos: Repositories) {}

  async history(userId: string, query: HistoryQuery = {}): Promise<HistoryPage> {
    const limit = clampLimit(query.limit);
    const filter: Filter<NotificationDocument> = { userId: new ObjectId(userId) };

    if (query.unreadOnly) filter.readAt = null;
    if (query.teamCode) filter.teamCode = query.teamCode.toUpperCase();
    if (query.since && query.before) {
      filter.hlc = { $gt: query.since, $lt: query.before };
    } else if (query.since) {
      filter.hlc = { $gt: query.since };
    } else if (query.before) {
      filter.hlc = { $lt: query.before };
    }

    const [rows, unreadCount] = await Promise.all([
      this.repos.notifications.find(filter).sort({ hlc: -1 }).limit(limit + 1).toArray(),
      this.unreadCount(userId),
    ]);

    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map(toPayload);
    return {
      items,
      unreadCount,
      cursor: items.length > 0 ? items[items.length - 1]!.hlc : null,
      hasMore,
    };
  }

  async unreadCount(userId: string): Promise<number> {
    return this.repos.notifications.countDocuments({ userId: new ObjectId(userId), readAt: null });
  }

  async markRead(userId: string, ids: readonly string[]): Promise<number> {
    const objectIds = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    if (objectIds.length === 0) throw badRequest('No valid notification ids supplied');
    const result = await this.repos.notifications.updateMany(
      { _id: { $in: objectIds }, userId: new ObjectId(userId), readAt: null },
      { $set: { readAt: new Date() } },
    );
    return result.modifiedCount;
  }

  async markAllRead(userId: string): Promise<number> {
    const result = await this.repos.notifications.updateMany(
      { userId: new ObjectId(userId), readAt: null },
      { $set: { readAt: new Date() } },
    );
    return result.modifiedCount;
  }

  async clear(userId: string): Promise<number> {
    const result = await this.repos.notifications.deleteMany({ userId: new ObjectId(userId) });
    return result.deletedCount;
  }
}

function clampLimit(limit?: number): number {
  if (!limit || Number.isNaN(limit)) return 50;
  return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(limit)));
}
