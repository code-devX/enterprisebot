import { describe, expect, it } from 'vitest';
import { BloomFilter } from '../../src/core/bloom-filter.js';

describe('BloomFilter', () => {
  it('never reports a false negative', () => {
    const filter = new BloomFilter(5_000, 0.01);
    const keys = Array.from({ length: 5_000 }, (_, i) => `event-${i}:user-${i % 97}`);
    keys.forEach((key) => filter.add(key));

    for (const key of keys) expect(filter.mightContain(key)).toBe(true);
  });

  it('stays within its configured false-positive rate', () => {
    const filter = new BloomFilter(10_000, 0.01);
    for (let i = 0; i < 10_000; i += 1) filter.add(`present-${i}`);

    let positives = 0;
    const probes = 20_000;
    for (let i = 0; i < probes; i += 1) {
      if (filter.mightContain(`absent-${i}`)) positives += 1;
    }

    expect(positives / probes).toBeLessThan(0.02);
  });

  it('answers negatively for an empty filter', () => {
    const filter = new BloomFilter(100);
    expect(filter.mightContain('anything')).toBe(false);
  });

  it('reports whether a key was newly added', () => {
    const filter = new BloomFilter(1_000);

    expect(filter.addIfAbsent('a')).toBe(true);
    expect(filter.addIfAbsent('a')).toBe(false);
  });

  it('derives bit and hash counts from the requested error rate', () => {
    const strict = new BloomFilter(1_000, 0.001);
    const loose = new BloomFilter(1_000, 0.1);

    expect(strict.bitCount).toBeGreaterThan(loose.bitCount);
    expect(strict.hashCount).toBeGreaterThan(loose.hashCount);
  });

  it('estimates saturation as load increases', () => {
    const filter = new BloomFilter(1_000, 0.01);
    expect(filter.saturation).toBe(0);
    for (let i = 0; i < 1_000; i += 1) filter.add(`k-${i}`);

    expect(filter.saturation).toBeGreaterThan(0);
    expect(filter.saturation).toBeLessThan(0.05);
  });

  it('forgets everything after a reset', () => {
    const filter = new BloomFilter(100);
    filter.add('a');
    filter.reset();

    expect(filter.mightContain('a')).toBe(false);
    expect(filter.count).toBe(0);
  });

  it('rejects invalid configuration', () => {
    expect(() => new BloomFilter(0)).toThrow(/positive/);
    expect(() => new BloomFilter(10, 0)).toThrow(/between 0 and 1/);
    expect(() => new BloomFilter(10, 1)).toThrow(/between 0 and 1/);
  });
});
