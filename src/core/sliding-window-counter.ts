/**
 * Per-second event counter over a circular array of buckets.
 *
 * The console shows throughput over the last minute, which needs a rate rather
 * than a running total. Holding a timestamp per event is unbounded; recomputing
 * from a list on every scrape is linear in traffic.
 *
 * One bucket per second in a fixed ring gives O(1) recording and O(window)
 * reads over a constant number of slots. Buckets are expired lazily on access,
 * so an idle counter costs nothing and no timer is needed to sweep it.
 */
export class SlidingWindowCounter {
  private readonly buckets: Float64Array;
  private readonly stamps: Float64Array;
  private total = 0;

  constructor(readonly windowSeconds = 60, private readonly now: () => number = Date.now) {
    if (!Number.isInteger(windowSeconds) || windowSeconds <= 0) {
      throw new Error('windowSeconds must be a positive integer');
    }
    this.buckets = new Float64Array(windowSeconds);
    this.stamps = new Float64Array(windowSeconds).fill(-1);
  }

  /** Lifetime total, unaffected by the window. */
  get lifetime(): number {
    return this.total;
  }

  record(amount = 1): void {
    const second = Math.floor(this.now() / 1000);
    const slot = second % this.windowSeconds;
    if (this.stamps[slot] !== second) {
      this.stamps[slot] = second;
      this.buckets[slot] = 0;
    }
    this.buckets[slot]! += amount;
    this.total += amount;
  }

  /** Events counted in the last `seconds`, defaulting to the whole window. */
  sum(seconds = this.windowSeconds): number {
    const span = Math.min(Math.max(1, Math.floor(seconds)), this.windowSeconds);
    const current = Math.floor(this.now() / 1000);
    const oldest = current - span + 1;

    let count = 0;
    for (let i = 0; i < this.windowSeconds; i += 1) {
      const stamp = this.stamps[i]!;
      if (stamp >= oldest && stamp <= current) count += this.buckets[i]!;
    }
    return count;
  }

  /** Mean events per second across `seconds`. */
  rate(seconds = this.windowSeconds): number {
    const span = Math.min(Math.max(1, Math.floor(seconds)), this.windowSeconds);
    return Math.round((this.sum(span) / span) * 100) / 100;
  }

  reset(): void {
    this.buckets.fill(0);
    this.stamps.fill(-1);
    this.total = 0;
  }
}
