/**
 * Token bucket rate limiter.
 *
 * Applied per connection so a single hot document cannot monopolise the event
 * loop, and per client on the write endpoints. Tokens are refilled lazily from
 * the elapsed time rather than by an interval timer, so the cost is O(1) per
 * call and idle buckets consume no CPU at all.
 */
export class TokenBucket {
  private tokens: number;
  private lastRefillMs: number;

  constructor(
    readonly burst: number,
    readonly refillPerSecond: number,
    private readonly now: () => number = Date.now,
  ) {
    if (burst <= 0 || refillPerSecond <= 0) {
      throw new Error('token bucket burst and refill rate must be positive');
    }
    this.tokens = burst;
    this.lastRefillMs = now();
  }

  get available(): number {
    this.refill();
    return Math.floor(this.tokens);
  }

  tryRemove(cost = 1): boolean {
    this.refill();
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }

  /** Milliseconds until `cost` tokens are available; 0 when they already are. */
  retryAfterMs(cost = 1): number {
    this.refill();
    if (this.tokens >= cost) return 0;
    return Math.ceil(((cost - this.tokens) / this.refillPerSecond) * 1000);
  }

  private refill(): void {
    const now = this.now();
    const elapsedMs = now - this.lastRefillMs;
    if (elapsedMs <= 0) return;
    this.lastRefillMs = now;
    this.tokens = Math.min(this.burst, this.tokens + (elapsedMs / 1000) * this.refillPerSecond);
  }
}
