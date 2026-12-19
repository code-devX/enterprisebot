/**
 * P-square quantile estimator (Jain & Chlamtac, 1985).
 *
 * The console reports p50, p95 and p99 of end-to-end delivery latency. Keeping
 * every sample and sorting on read is O(n) memory and O(n log n) per scrape,
 * and a fixed reservoir trades accuracy for the same memory this uses in total.
 *
 * P-square keeps five markers and moves them with a piecewise-parabolic
 * prediction as observations arrive, so each sample costs O(1) time and the
 * whole estimator costs constant memory regardless of how many events flow
 * through it. Accuracy is within a few percent of the exact quantile for the
 * smooth, long-tailed distributions that latency produces.
 */

const MARKERS = 5;

export class StreamingQuantile {
  private readonly heights = new Array<number>(MARKERS).fill(0);
  private readonly positions = new Array<number>(MARKERS).fill(0);
  private readonly desired = new Array<number>(MARKERS).fill(0);
  private readonly increments = new Array<number>(MARKERS).fill(0);
  private readonly warmup: number[] = [];
  private observations = 0;
  private minimum = Number.POSITIVE_INFINITY;
  private maximum = Number.NEGATIVE_INFINITY;

  constructor(readonly quantile: number) {
    if (quantile <= 0 || quantile >= 1) throw new Error('quantile must be between 0 and 1');
  }

  get count(): number {
    return this.observations;
  }

  get min(): number | null {
    return this.observations === 0 ? null : this.minimum;
  }

  get max(): number | null {
    return this.observations === 0 ? null : this.maximum;
  }

  add(value: number): void {
    if (!Number.isFinite(value)) return;
    this.observations += 1;
    this.minimum = Math.min(this.minimum, value);
    this.maximum = Math.max(this.maximum, value);

    if (this.observations <= MARKERS) {
      this.warmup.push(value);
      if (this.observations === MARKERS) this.initialise();
      return;
    }

    const cell = this.locate(value);
    for (let i = cell + 1; i < MARKERS; i += 1) this.positions[i]! += 1;
    for (let i = 0; i < MARKERS; i += 1) this.desired[i]! += this.increments[i]!;
    this.adjust();
  }

  /** Current estimate, or null until enough samples have arrived. */
  value(): number | null {
    if (this.observations === 0) return null;
    if (this.observations < MARKERS) {
      const sorted = [...this.warmup].sort((a, b) => a - b);
      const index = Math.min(sorted.length - 1, Math.floor(this.quantile * sorted.length));
      return sorted[index]!;
    }
    return this.heights[2]!;
  }

  reset(): void {
    this.heights.fill(0);
    this.positions.fill(0);
    this.desired.fill(0);
    this.increments.fill(0);
    this.warmup.length = 0;
    this.observations = 0;
    this.minimum = Number.POSITIVE_INFINITY;
    this.maximum = Number.NEGATIVE_INFINITY;
  }

  private initialise(): void {
    const sorted = [...this.warmup].sort((a, b) => a - b);
    const p = this.quantile;
    for (let i = 0; i < MARKERS; i += 1) {
      this.heights[i] = sorted[i]!;
      this.positions[i] = i;
    }
    this.desired[0] = 0;
    this.desired[1] = 2 * p;
    this.desired[2] = 4 * p;
    this.desired[3] = 2 + 2 * p;
    this.desired[4] = 4;

    this.increments[0] = 0;
    this.increments[1] = p / 2;
    this.increments[2] = p;
    this.increments[3] = (1 + p) / 2;
    this.increments[4] = 1;
  }

  /** Index of the cell the value falls into, stretching the extremes to fit. */
  private locate(value: number): number {
    if (value < this.heights[0]!) {
      this.heights[0] = value;
      return 0;
    }
    for (let i = 0; i < MARKERS - 1; i += 1) {
      if (value < this.heights[i + 1]!) return i;
    }
    this.heights[MARKERS - 1] = Math.max(this.heights[MARKERS - 1]!, value);
    return MARKERS - 2;
  }

  /** Moves interior markers toward their desired positions. */
  private adjust(): void {
    for (let i = 1; i < MARKERS - 1; i += 1) {
      const gap = this.desired[i]! - this.positions[i]!;
      const forward = this.positions[i + 1]! - this.positions[i]!;
      const backward = this.positions[i - 1]! - this.positions[i]!;

      if ((gap >= 1 && forward > 1) || (gap <= -1 && backward < -1)) {
        const direction = Math.sign(gap);
        const parabolic = this.parabolic(i, direction);
        this.heights[i] =
          this.heights[i - 1]! < parabolic && parabolic < this.heights[i + 1]!
            ? parabolic
            : this.linear(i, direction);
        this.positions[i]! += direction;
      }
    }
  }

  private parabolic(i: number, direction: number): number {
    const position = this.positions;
    const height = this.heights;
    const forward = position[i + 1]! - position[i]!;
    const backward = position[i]! - position[i - 1]!;

    return (
      height[i]! +
      (direction / (position[i + 1]! - position[i - 1]!)) *
        ((backward + direction) * ((height[i + 1]! - height[i]!) / forward) +
          (forward - direction) * ((height[i]! - height[i - 1]!) / backward))
    );
  }

  private linear(i: number, direction: number): number {
    const neighbour = i + direction;
    return (
      this.heights[i]! +
      (direction * (this.heights[neighbour]! - this.heights[i]!)) /
        (this.positions[neighbour]! - this.positions[i]!)
    );
  }
}

/** p50, p95 and p99 of one series, fed from a single pass over the samples. */
export class LatencyDigest {
  private readonly p50 = new StreamingQuantile(0.5);
  private readonly p95 = new StreamingQuantile(0.95);
  private readonly p99 = new StreamingQuantile(0.99);
  private total = 0;

  add(milliseconds: number): void {
    this.p50.add(milliseconds);
    this.p95.add(milliseconds);
    this.p99.add(milliseconds);
    this.total += milliseconds;
  }

  snapshot(): {
    count: number;
    meanMs: number | null;
    p50Ms: number | null;
    p95Ms: number | null;
    p99Ms: number | null;
    minMs: number | null;
    maxMs: number | null;
  } {
    const count = this.p50.count;
    return {
      count,
      meanMs: count === 0 ? null : round(this.total / count),
      p50Ms: round(this.p50.value()),
      p95Ms: round(this.p95.value()),
      p99Ms: round(this.p99.value()),
      minMs: round(this.p50.min),
      maxMs: round(this.p50.max),
    };
  }

  reset(): void {
    this.p50.reset();
    this.p95.reset();
    this.p99.reset();
    this.total = 0;
  }
}

function round(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}
