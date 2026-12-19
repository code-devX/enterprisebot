import { EventEmitter } from 'node:events';
import type { ChangeStream, ChangeStreamDocument, ResumeToken } from 'mongodb';
import { LruCache } from '../core/lru-cache.js';
import { RetryScheduler } from '../core/retry-scheduler.js';
import { bucketOf } from '../core/jump-hash.js';
import { HybridLogicalClock, decodeHlc, encodeHlc } from '../core/hybrid-logical-clock.js';
import { changesFromUpdateDescription, coveringPaths, diffDocuments } from '../domain/diff.js';
import type { ChangeOperation, NormalizedChange, TeamDocument } from '../domain/types.js';
import type { Repositories } from '../db/client.js';
import { createLogger } from '../util/logger.js';

const log = createLogger('watcher');

const CHECKPOINT_ID = 'teams';
const CHECKPOINT_FLUSH_MS = 500;

export interface WatcherOptions {
  shardCount?: number;
  shardIndex?: number;
  snapshotCacheSize?: number;
}

export type WatcherState = 'idle' | 'starting' | 'running' | 'reconnecting' | 'stopped';

/**
 * Tails the `teams` change stream and turns raw change events into normalised,
 * totally ordered field-level changes.
 *
 * Responsibilities, in the order they matter:
 *
 *   1. Durability. The resume token of the last processed event is checkpointed,
 *      so a restart resumes from the oplog position it reached instead of losing
 *      or replaying the whole window. Delivery is therefore at-least-once at the
 *      stream, made effectively-once by the unique `(userId, eventId)` index.
 *   2. Before-values. `updateDescription` says which fields changed and to what,
 *      but not what they held before. Pre-images give that directly; when the
 *      cluster has none, an LRU of recent document snapshots stands in.
 *   3. Ordering. Every event is stamped with a hybrid logical clock so events in
 *      the same millisecond still have a stable, resumable order.
 *   4. Sharding. A jump-hash gate on the team id lets several processes tail the
 *      same stream while each owns a disjoint slice of documents.
 */
export class ChangeStreamWatcher extends EventEmitter {
  private stream: ChangeStream<TeamDocument> | null = null;
  private readonly snapshots: LruCache<string, TeamDocument>;
  private readonly retries = new RetryScheduler({ baseMs: 500, maxMs: 20_000, maxAttempts: 1_000 });
  private readonly clock = new HybridLogicalClock();
  private readonly shardCount: number;
  private readonly shardIndex: number;
  private pendingToken: ResumeToken | null = null;
  private checkpointTimer: NodeJS.Timeout | null = null;
  private state: WatcherState = 'idle';
  private processed = 0;
  private skipped = 0;

  constructor(private readonly repos: Repositories, options: WatcherOptions = {}) {
    super();
    this.shardCount = options.shardCount ?? 1;
    this.shardIndex = options.shardIndex ?? 0;
    this.snapshots = new LruCache<string, TeamDocument>(options.snapshotCacheSize ?? 512);
  }

  get status(): { state: WatcherState; processed: number; skipped: number; hlc: string; cache: object } {
    return {
      state: this.state,
      processed: this.processed,
      skipped: this.skipped,
      hlc: encodeHlc(this.clock.current()),
      cache: this.snapshots.stats,
    };
  }

  async start(): Promise<void> {
    if (this.state === 'running' || this.state === 'starting') return;
    this.state = 'starting';

    const checkpoint = await this.repos.checkpoints.findOne({ _id: CHECKPOINT_ID });
    if (checkpoint?.hlc) this.clock.observe(decodeHlc(checkpoint.hlc));
    await this.primeSnapshots();

    this.open(checkpoint?.resumeToken as ResumeToken | undefined);
  }

  async stop(): Promise<void> {
    this.state = 'stopped';
    this.retries.stop();
    await this.flushCheckpoint();
    if (this.checkpointTimer) clearTimeout(this.checkpointTimer);
    this.checkpointTimer = null;
    const stream = this.stream;
    this.stream = null;
    await stream?.close().catch(() => undefined);
    this.emit('status', this.status);
  }

  private open(resumeToken?: ResumeToken): void {
    const stream = this.repos.teams.watch<TeamDocument>([], {
      fullDocument: 'updateLookup',
      fullDocumentBeforeChange: 'whenAvailable',
      ...(resumeToken ? { resumeAfter: resumeToken } : {}),
    });

    stream.on('change', (event) => {
      void this.handle(event).catch((error) => {
        log.error('event processing failed', { reason: describe(error) });
      });
    });

    stream.on('error', (error) => {
      if (this.state === 'stopped') return;
      log.warn('change stream error, scheduling reconnect', { reason: describe(error) });
      this.reconnect();
    });

    stream.on('close', () => {
      if (this.state === 'stopped') return;
      this.reconnect();
    });

    this.stream = stream;
    this.state = 'running';
    log.info('watching collection', {
      collection: 'teams',
      resumed: Boolean(resumeToken),
      shard: `${this.shardIndex + 1}/${this.shardCount}`,
    });
    this.emit('status', this.status);
  }

  private reconnect(): void {
    const stream = this.stream;
    this.stream = null;
    void stream?.close().catch(() => undefined);

    this.state = 'reconnecting';
    this.emit('status', this.status);
    this.retries.schedule('change-stream', async () => {
      const checkpoint = await this.repos.checkpoints.findOne({ _id: CHECKPOINT_ID });
      this.open(checkpoint?.resumeToken as ResumeToken | undefined);
    }, 0);
  }

  private async handle(event: ChangeStreamDocument<TeamDocument>): Promise<void> {
    this.pendingToken = event._id as ResumeToken;
    this.scheduleCheckpoint();

    if (!isDocumentChange(event)) return;

    const teamId = event.documentKey._id.toHexString();
    if (!this.ownsShard(teamId)) {
      this.skipped += 1;
      return;
    }

    const preImage =
      'fullDocumentBeforeChange' in event ? (event.fullDocumentBeforeChange as TeamDocument | undefined) : undefined;
    const before = preImage ?? this.snapshots.get(teamId);
    const after = 'fullDocument' in event ? (event.fullDocument as TeamDocument | undefined) : undefined;

    const changes =
      event.operationType === 'update' && event.updateDescription
        ? changesFromUpdateDescription(event.updateDescription, before)
        : diffDocuments(event.operationType === 'insert' ? undefined : before, after);

    if (after) this.snapshots.set(teamId, after);
    else this.snapshots.delete(teamId);

    const identity = after ?? before;
    const normalized: NormalizedChange = {
      eventId: resumeTokenData(event._id),
      operation: event.operationType as ChangeOperation,
      teamId: event.documentKey._id,
      teamCode: identity?.code ?? 'UNKNOWN',
      teamName: identity?.name ?? 'Unknown team',
      changedPaths: event.operationType === 'delete' ? ['*'] : coveringPaths(changes),
      changes,
      occurredAt: event.clusterTime ? new Date(event.clusterTime.getHighBits() * 1000) : new Date(),
      detectedAt: new Date(),
    };

    this.processed += 1;
    this.clock.tick();
    this.emit('change', normalized, encodeHlc(this.clock.current()));
  }

  private ownsShard(teamId: string): boolean {
    return this.shardCount === 1 || bucketOf(teamId, this.shardCount) === this.shardIndex;
  }

  /**
   * Coalesces checkpoint writes: a burst of a thousand events costs one upsert
   * per flush window instead of a thousand, and the token written is always the
   * most recent one seen.
   */
  private scheduleCheckpoint(): void {
    if (this.checkpointTimer) return;
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = null;
      void this.flushCheckpoint();
    }, CHECKPOINT_FLUSH_MS);
    this.checkpointTimer.unref?.();
  }

  private async flushCheckpoint(): Promise<void> {
    const token = this.pendingToken;
    if (!token) return;
    this.pendingToken = null;
    try {
      await this.repos.checkpoints.updateOne(
        { _id: CHECKPOINT_ID },
        { $set: { resumeToken: token, hlc: encodeHlc(this.clock.current()), updatedAt: new Date() } },
        { upsert: true },
      );
    } catch (error) {
      this.pendingToken ??= token;
      log.warn('checkpoint write failed, will retry', { reason: describe(error) });
    }
  }

  private async primeSnapshots(): Promise<void> {
    const teams = await this.repos.teams.find({}).toArray();
    for (const team of teams) this.snapshots.set(team._id.toHexString(), team);
  }
}

type DocumentChange = Extract<
  ChangeStreamDocument<TeamDocument>,
  { operationType: 'insert' | 'update' | 'replace' | 'delete' }
>;

function isDocumentChange(event: ChangeStreamDocument<TeamDocument>): event is DocumentChange {
  return (
    event.operationType === 'insert' ||
    event.operationType === 'update' ||
    event.operationType === 'replace' ||
    event.operationType === 'delete'
  );
}

function resumeTokenData(token: unknown): string {
  if (token && typeof token === 'object' && '_data' in token) {
    return String((token as { _data: unknown })._data);
  }
  return JSON.stringify(token);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
