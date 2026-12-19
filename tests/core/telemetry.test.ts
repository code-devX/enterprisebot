import { describe, expect, it } from 'vitest';
import { LatencyDigest, StreamingQuantile } from '../../src/core/streaming-quantile.js';
import { SlidingWindowCounter } from '../../src/core/sliding-window-counter.js';

function exactQuantile(values: readonly number[], quantile: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(quantile * sorted.length))]!;
}

describe('StreamingQuantile', () => {
  it('returns nothing before it has seen anything', () => {
    expect(new StreamingQuantile(0.5).value()).toBeNull();
  });

  it('is exact while still inside the warmup window', () => {
    const estimator = new StreamingQuantile(0.5);
    [10, 2, 8].forEach((value) => estimator.add(value));

    expect(estimator.value()).toBe(8);
    expect(estimator.count).toBe(3);
  });

  it('estimates the median of a uniform stream within a few percent', () => {
    const estimator = new StreamingQuantile(0.5);
    const samples: number[] = [];
    let seed = 7;
    for (let i = 0; i < 20_000; i += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const value = (seed / 2147483648) * 1000;
      samples.push(value);
      estimator.add(value);
    }

    const exact = exactQuantile(samples, 0.5);
    expect(Math.abs(estimator.value()! - exact) / exact).toBeLessThan(0.05);
  });

  it('estimates a high quantile of a long-tailed stream', () => {
    const estimator = new StreamingQuantile(0.95);
    const samples: number[] = [];
    let seed = 99;
    for (let i = 0; i < 20_000; i += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const uniform = seed / 2147483648;
      const value = -Math.log(1 - uniform * 0.999) * 40;
      samples.push(value);
      estimator.add(value);
    }

    const exact = exactQuantile(samples, 0.95);
    expect(Math.abs(estimator.value()! - exact) / exact).toBeLessThan(0.1);
  });

  it('holds constant memory however many samples arrive', () => {
    const estimator = new StreamingQuantile(0.99);
    for (let i = 0; i < 200_000; i += 1) estimator.add(i % 500);

    expect(estimator.count).toBe(200_000);
    expect(JSON.stringify(estimator).length).toBeLessThan(400);
  });

  it('tracks the exact minimum and maximum alongside the estimate', () => {
    const estimator = new StreamingQuantile(0.5);
    [5, 1, 9, 3, 7, 100, 0].forEach((value) => estimator.add(value));

    expect(estimator.min).toBe(0);
    expect(estimator.max).toBe(100);
  });

  it('ignores values that are not finite', () => {
    const estimator = new StreamingQuantile(0.5);
    estimator.add(Number.NaN);
    estimator.add(Number.POSITIVE_INFINITY);

    expect(estimator.count).toBe(0);
  });

  it('rejects a quantile outside the open unit interval', () => {
    expect(() => new StreamingQuantile(0)).toThrow(/between 0 and 1/);
    expect(() => new StreamingQuantile(1)).toThrow(/between 0 and 1/);
  });
});

describe('LatencyDigest', () => {
  it('reports an empty snapshot before any sample', () => {
    expect(new LatencyDigest().snapshot()).toMatchObject({ count: 0, p50Ms: null, p95Ms: null });
  });

  it('orders its percentiles and brackets them with min and max', () => {
    const digest = new LatencyDigest();
    for (let i = 1; i <= 5_000; i += 1) digest.add(i % 250);

    const snapshot = digest.snapshot();
    expect(snapshot.count).toBe(5_000);
    expect(snapshot.minMs!).toBeLessThanOrEqual(snapshot.p50Ms!);
    expect(snapshot.p50Ms!).toBeLessThanOrEqual(snapshot.p95Ms!);
    expect(snapshot.p95Ms!).toBeLessThanOrEqual(snapshot.maxMs!);
  });

  it('forgets everything after a reset', () => {
    const digest = new LatencyDigest();
    digest.add(12);
    digest.reset();

    expect(digest.snapshot().count).toBe(0);
  });
});

describe('SlidingWindowCounter', () => {
  it('counts events inside the window', () => {
    let now = 0;
    const counter = new SlidingWindowCounter(60, () => now);
    for (let i = 0; i < 5; i += 1) counter.record();

    expect(counter.sum()).toBe(5);
    expect(counter.lifetime).toBe(5);
  });

  it('drops buckets that have aged out of the window', () => {
    let now = 0;
    const counter = new SlidingWindowCounter(10, () => now);
    counter.record(4);

    now = 20_000;
    expect(counter.sum()).toBe(0);
    expect(counter.lifetime).toBe(4);
  });

  it('keeps a partial window as it slides', () => {
    let now = 0;
    const counter = new SlidingWindowCounter(10, () => now);
    for (let second = 0; second < 10; second += 1) {
      now = second * 1000;
      counter.record();
    }

    now = 14_000;
    expect(counter.sum()).toBe(5);
  });

  it('averages the rate over the requested span', () => {
    let now = 0;
    const counter = new SlidingWindowCounter(60, () => now);
    for (let second = 0; second < 10; second += 1) {
      now = second * 1000;
      counter.record(4);
    }

    expect(counter.rate(10)).toBe(4);
  });

  it('reuses a slot rather than growing when the ring wraps', () => {
    let now = 0;
    const counter = new SlidingWindowCounter(5, () => now);
    for (let second = 0; second < 1_000; second += 1) {
      now = second * 1000;
      counter.record();
    }

    expect(counter.sum()).toBe(5);
    expect(counter.lifetime).toBe(1_000);
  });

  it('rejects an invalid window', () => {
    expect(() => new SlidingWindowCounter(0)).toThrow(/positive integer/);
    expect(() => new SlidingWindowCounter(1.5)).toThrow(/positive integer/);
  });
});
