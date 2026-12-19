import { ObjectId, type AnyBulkWriteOperation } from 'mongodb';
import { BloomFilter } from '../core/bloom-filter.js';
import { RetryScheduler } from '../core/retry-scheduler.js';
import { pathsOverlap, type SubscriptionRegistry } from './subscription-registry.js';
import { ConnectionHub } from './connection-hub.js';
import type { Metrics } from '../observability/metrics.js';
import type { FieldChange, NormalizedChange, NotificationDocument, NotificationPayload } from '../domain/types.js';
import type { Repositories } from '../db/client.js';
import { createLogger } from '../util/logger.js';

const log = createLogger('delivery');

const DUPLICATE_KEY = 11000;
const BLOOM_CAPACITY = 200_000;
const BLOOM_ERROR_RATE = 0.01;

export interface DeliveryResult {
  matched: number;
  persisted: number;
  pushed: number;
  duplicates: number;
}

/**
 * Fan-out stage: resolves subscribers for a change, writes one durable row per
 * subscriber, then pushes to whoever is connected.
 *
 * Durability comes first and deliberately so. The row is written before the push
 * is attempted, which is what makes the offline requirement work without a
 * second mechanism: an absent user simply has unread rows waiting, and a
 * connected user gets the same row twice over - once live, once in history -
 * identified by the same id.
 *
 * Exactly-once per user per event is enforced by the unique `(userId, eventId)`
 * index, so a resumed change stream re-presenting an event cannot produce a
 * second row or a second push. The bloom filter in front of that index answers
 * "certainly never delivered" with no I/O; only the recipients it cannot vouch
 * for are confirmed against the index. A false positive therefore costs one
 * indexed read and never a dropped notification, because the read - not the
 * filter - decides.
 */
export class DeliveryEngine {
  private readonly seen = new BloomFilter(BLOOM_CAPACITY, BLOOM_ERROR_RATE);
  private readonly retries = new RetryScheduler({ baseMs: 400, maxMs: 15_000, maxAttempts: 8 });
  private totals: DeliveryResult = { matched: 0, persisted: 0, pushed: 0, duplicates: 0 };

  constructor(
    private readonly repos: Repositories,
    private readonly registry: SubscriptionRegistry,
    private readonly hub: ConnectionHub,
    private readonly metrics: Metrics,
  ) {}

  get stats(): DeliveryResult & { bloomSaturation: number; pendingRetries: number } {
    return {
      ...this.totals,
      bloomSaturation: Number(this.seen.saturation.toFixed(6)),
      pendingRetries: this.retries.size,
    };
  }

  async deliver(change: NormalizedChange, hlc: string): Promise<DeliveryResult> {
    const teamId = change.teamId.toHexString();
    const matches = this.registry.match(teamId, change.changedPaths);
    if (matches.size === 0) return { matched: 0, persisted: 0, pushed: 0, duplicates: 0 };

    const alreadyDelivered = await this.resolveDelivered(change.eventId, [...matches.keys()]);
    const documents = [...matches]
      .filter(([userId]) => !alreadyDelivered.has(userId))
      .map(([userId, matchedPaths]) => this.buildNotification(change, hlc, userId, matchedPaths));

    const { persisted, duplicates } = await this.persist(documents, change.eventId);
    for (const document of documents) this.seen.add(`${change.eventId}:${document.userId.toHexString()}`);
    let pushed = 0;
    for (const document of documents) {
      if (!persisted.has(document._id.toHexString())) continue;
      pushed += this.hub.push(document.userId.toHexString(), toPayload(document)) > 0 ? 1 : 0;
    }

    const result = {
      matched: matches.size,
      persisted: persisted.size,
      pushed,
      duplicates: duplicates + alreadyDelivered.size,
    };
    this.totals = {
      matched: this.totals.matched + result.matched,
      persisted: this.totals.persisted + result.persisted,
      pushed: this.totals.pushed + result.pushed,
      duplicates: this.totals.duplicates + result.duplicates,
    };

    this.metrics.recordFanout({
      matched: result.matched,
      persisted: result.persisted,
      delivered: pushed,
      duplicates: result.duplicates,
      elapsedMs: Date.now() - change.detectedAt.getTime(),
    });

    if (this.seen.count > BLOOM_CAPACITY) this.seen.reset();

    log.debug('fanned out', { team: change.teamCode, operation: change.operation, ...result });
    return result;
  }

  stop(): void {
    this.retries.stop();
  }

  /**
   * Users this event has provably already been delivered to. The bloom filter
   * clears the majority with zero reads; the remainder are checked against the
   * unique index in a single covered query.
   */
  private async resolveDelivered(eventId: string, userIds: readonly string[]): Promise<Set<string>> {
    const suspects = userIds.filter((userId) => this.seen.mightContain(`${eventId}:${userId}`));
    if (suspects.length === 0) return new Set();

    const rows = await this.repos.notifications
      .find(
        { eventId, userId: { $in: suspects.map((userId) => new ObjectId(userId)) } },
        { projection: { userId: 1 } },
      )
      .toArray();
    return new Set(rows.map((row) => row.userId.toHexString()));
  }

  private buildNotification(
    change: NormalizedChange,
    hlc: string,
    userId: string,
    matchedPaths: string[],
  ): NotificationDocument {
    return {
      _id: new ObjectId(),
      userId: new ObjectId(userId),
      hlc,
      eventId: change.eventId,
      teamId: change.teamId,
      teamCode: change.teamCode,
      teamName: change.teamName,
      operation: change.operation,
      changedPaths: change.changedPaths,
      matchedPaths,
      // A field-level subscriber sees only the fields they asked about.
      changes: projectChanges(change.changes, matchedPaths),
      detectedAt: change.detectedAt,
      readAt: null,
      createdAt: new Date(),
    };
  }

  /** Inserts unordered so one duplicate cannot block the rest of the batch. */
  private async persist(
    documents: NotificationDocument[],
    eventId: string,
  ): Promise<{ persisted: Set<string>; duplicates: number }> {
    if (documents.length === 0) return { persisted: new Set(), duplicates: 0 };

    const operations: AnyBulkWriteOperation<NotificationDocument>[] = documents.map((document) => ({
      insertOne: { document },
    }));

    try {
      await this.repos.notifications.bulkWrite(operations, { ordered: false });
      return { persisted: new Set(documents.map((document) => document._id.toHexString())), duplicates: 0 };
    } catch (error) {
      const writeErrors = extractWriteErrors(error);
      if (writeErrors === null) {
        this.retries.schedule(`persist:${eventId}`, async () => {
          await this.persist(documents, eventId);
        });
        log.warn('notification batch deferred', { eventId, reason: describe(error) });
        return { persisted: new Set(), duplicates: 0 };
      }

      const failedIndexes = new Set(writeErrors.map((writeError) => writeError.index));
      const unexpected = writeErrors.filter((writeError) => writeError.code !== DUPLICATE_KEY);
      if (unexpected.length > 0) {
        log.warn('partial notification failure', { eventId, failures: unexpected.length });
      }

      const persisted = new Set<string>();
      documents.forEach((document, index) => {
        if (!failedIndexes.has(index)) persisted.add(document._id.toHexString());
      });
      return { persisted, duplicates: writeErrors.length - unexpected.length };
    }
  }
}

/** Keeps only the changes that overlap the subscriber's own paths. */
export function projectChanges(changes: readonly FieldChange[], matchedPaths: readonly string[]): FieldChange[] {
  if (matchedPaths.includes('*')) return [...changes];
  const projected = changes.filter((change) =>
    matchedPaths.some((subscribed) => pathsOverlap(subscribed, change.path)),
  );
  return projected.length > 0 ? projected : [...changes];
}

export function toPayload(document: NotificationDocument): NotificationPayload {
  return {
    id: document._id.toHexString(),
    hlc: document.hlc,
    eventId: document.eventId,
    teamId: document.teamId.toHexString(),
    teamCode: document.teamCode,
    teamName: document.teamName,
    operation: document.operation,
    changedPaths: document.changedPaths,
    matchedPaths: document.matchedPaths,
    changes: document.changes,
    // Rows written before detection timestamps existed fall back to their write time.
    detectedAt: (document.detectedAt ?? document.createdAt).toISOString(),
    readAt: document.readAt ? document.readAt.toISOString() : null,
    createdAt: document.createdAt.toISOString(),
  };
}

interface BulkWriteError {
  index: number;
  code: number;
}

function extractWriteErrors(error: unknown): BulkWriteError[] | null {
  if (!error || typeof error !== 'object' || !('writeErrors' in error)) return null;
  const raw = (error as { writeErrors: unknown }).writeErrors;
  const list = Array.isArray(raw) ? raw : [raw];
  const parsed = list
    .map((entry) => {
      const source = (entry as { err?: { index?: number; code?: number }; index?: number; code?: number }).err ?? entry;
      const { index, code } = source as { index?: number; code?: number };
      return typeof index === 'number' && typeof code === 'number' ? { index, code } : null;
    })
    .filter((entry): entry is BulkWriteError => entry !== null);
  return parsed.length > 0 ? parsed : null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
