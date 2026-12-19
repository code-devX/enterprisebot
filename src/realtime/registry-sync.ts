import type { ChangeStream, ChangeStreamDocument } from 'mongodb';
import { RetryScheduler } from '../core/retry-scheduler.js';
import type { SubscriptionRegistry } from './subscription-registry.js';
import type { SubscriptionDocument } from '../domain/types.js';
import type { Repositories } from '../db/client.js';
import { createLogger } from '../util/logger.js';

const log = createLogger('registry-sync');

/**
 * Keeps the in-memory routing table in step with the `subscriptions`
 * collection.
 *
 * Without this, the table is only correct for subscriptions that passed through
 * this process: a second instance behind the same load balancer would never
 * learn about a subscription created by the first, and a direct write to the
 * collection would be invisible until the next restart. Watching the collection
 * makes the table converge wherever the write happened, which is the piece that
 * lets `SHARD_COUNT` be greater than one.
 *
 * A delete event carries only `documentKey`, so an id to owner index is kept
 * alongside - cheaper and with fewer cluster prerequisites than enabling
 * pre-images on a second collection.
 */
export class RegistrySync {
  private stream: ChangeStream<SubscriptionDocument> | null = null;
  private readonly owners = new Map<string, { userId: string; teamId: string }>();
  private readonly retries = new RetryScheduler({ baseMs: 500, maxMs: 20_000, maxAttempts: 1_000 });
  private stopped = false;
  private applied = 0;

  constructor(private readonly repos: Repositories, private readonly registry: SubscriptionRegistry) {}

  get status(): { applied: number; tracked: number } {
    return { applied: this.applied, tracked: this.owners.size };
  }

  /** Loads the collection into the registry, then tails it for changes. */
  async start(): Promise<void> {
    const subscriptions = await this.repos.subscriptions.find({}).toArray();
    this.registry.load(subscriptions);
    this.owners.clear();
    for (const subscription of subscriptions) this.track(subscription);

    log.info('routing table hydrated', {
      subscriptions: subscriptions.length,
      teams: this.registry.teamCount,
      pathEntries: this.registry.entryCount,
    });
    this.open();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.retries.stop();
    const stream = this.stream;
    this.stream = null;
    await stream?.close().catch(() => undefined);
  }

  /** Records a subscription written through this process, ahead of the stream. */
  track(subscription: Pick<SubscriptionDocument, '_id' | 'userId' | 'teamId'>): void {
    this.owners.set(subscription._id.toHexString(), {
      userId: subscription.userId.toHexString(),
      teamId: subscription.teamId.toHexString(),
    });
  }

  private open(): void {
    const stream = this.repos.subscriptions.watch<SubscriptionDocument>([], { fullDocument: 'updateLookup' });

    stream.on('change', (event) => this.apply(event));
    stream.on('error', (error) => {
      if (this.stopped) return;
      log.warn('subscription stream error, scheduling reconnect', {
        reason: error instanceof Error ? error.message : String(error),
      });
      this.reconnect();
    });
    stream.on('close', () => {
      if (!this.stopped) this.reconnect();
    });

    this.stream = stream;
  }

  private reconnect(): void {
    const stream = this.stream;
    this.stream = null;
    void stream?.close().catch(() => undefined);
    this.retries.schedule('subscription-stream', () => this.open(), 0);
  }

  private apply(event: ChangeStreamDocument<SubscriptionDocument>): void {
    if (event.operationType === 'delete') {
      const id = event.documentKey._id.toHexString();
      const owner = this.owners.get(id);
      if (!owner) return;
      this.owners.delete(id);
      this.registry.remove(owner.userId, owner.teamId);
      this.applied += 1;
      log.debug('subscription removed by stream', owner);
      return;
    }

    if (event.operationType !== 'insert' && event.operationType !== 'update' && event.operationType !== 'replace') {
      return;
    }

    const document = event.fullDocument;
    if (!document) return;

    this.track(document);
    this.registry.set(document.userId.toHexString(), document.teamId.toHexString(), document.paths);
    this.applied += 1;
    log.debug('subscription applied by stream', { team: document.teamCode, paths: document.paths });
  }
}
