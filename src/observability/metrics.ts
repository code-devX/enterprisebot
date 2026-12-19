import { SlidingWindowCounter } from '../core/sliding-window-counter.js';
import { LatencyDigest } from '../core/streaming-quantile.js';

export interface MetricsSnapshot {
  throughput: {
    ingestedTotal: number;
    deliveredTotal: number;
    ingestPerSecond: number;
    deliverPerSecond: number;
    ingestedLastMinute: number;
    deliveredLastMinute: number;
  };
  fanout: {
    matched: number;
    persisted: number;
    delivered: number;
    suppressedDuplicates: number;
    droppedToLaggingClients: number;
  };
  latency: ReturnType<LatencyDigest['snapshot']>;
  startedAt: string;
  uptimeSeconds: number;
}

/**
 * Process-wide counters for the delivery pipeline.
 *
 * Totals are plain integers, throughput comes from per-second ring buckets, and
 * latency percentiles come from a constant-memory streaming estimator, so the
 * cost of observing the service does not grow with the traffic through it.
 */
export class Metrics {
  private readonly ingest = new SlidingWindowCounter(60);
  private readonly deliver = new SlidingWindowCounter(60);
  private readonly pipeline = new LatencyDigest();
  private readonly startedAt = new Date();

  private matched = 0;
  private persisted = 0;
  private duplicates = 0;
  private dropped = 0;

  recordIngest(): void {
    this.ingest.record();
  }

  /** `elapsedMs` spans detection of the change to handing it to the transport. */
  recordFanout(input: {
    matched: number;
    persisted: number;
    delivered: number;
    duplicates: number;
    elapsedMs: number;
  }): void {
    this.matched += input.matched;
    this.persisted += input.persisted;
    this.duplicates += input.duplicates;
    if (input.delivered > 0) this.deliver.record(input.delivered);
    if (input.persisted > 0) this.pipeline.add(input.elapsedMs);
  }

  recordDropped(count: number): void {
    this.dropped += count;
  }

  snapshot(): MetricsSnapshot {
    return {
      throughput: {
        ingestedTotal: this.ingest.lifetime,
        deliveredTotal: this.deliver.lifetime,
        ingestPerSecond: this.ingest.rate(10),
        deliverPerSecond: this.deliver.rate(10),
        ingestedLastMinute: this.ingest.sum(),
        deliveredLastMinute: this.deliver.sum(),
      },
      fanout: {
        matched: this.matched,
        persisted: this.persisted,
        delivered: this.deliver.lifetime,
        suppressedDuplicates: this.duplicates,
        droppedToLaggingClients: this.dropped,
      },
      latency: this.pipeline.snapshot(),
      startedAt: this.startedAt.toISOString(),
      uptimeSeconds: Math.round((Date.now() - this.startedAt.getTime()) / 1000),
    };
  }
}
