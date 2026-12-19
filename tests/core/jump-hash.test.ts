import { describe, expect, it } from 'vitest';
import { bucketOf, hashKey, jumpHash } from '../../src/core/jump-hash.js';

describe('jumpHash', () => {
  it('always returns a bucket inside range', () => {
    for (let i = 0; i < 2_000; i += 1) {
      const bucket = jumpHash(hashKey(`key-${i}`), 16);
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThan(16);
    }
  });

  it('is deterministic for the same key', () => {
    const key = hashKey('507f1f77bcf86cd799439011');
    expect(jumpHash(key, 32)).toBe(jumpHash(key, 32));
  });

  it('places everything in bucket zero for a single bucket', () => {
    for (let i = 0; i < 100; i += 1) expect(bucketOf(`team-${i}`, 1)).toBe(0);
  });

  it('distributes close to uniformly', () => {
    const buckets = 8;
    const keys = 40_000;
    const counts = new Array<number>(buckets).fill(0);
    for (let i = 0; i < keys; i += 1) counts[bucketOf(`doc-${i}`, buckets)]! += 1;

    const expected = keys / buckets;
    for (const count of counts) {
      expect(Math.abs(count - expected) / expected).toBeLessThan(0.05);
    }
  });

  it('moves only the keys it has to when a bucket is added', () => {
    const keys = Array.from({ length: 20_000 }, (_, i) => `doc-${i}`);
    const moved = keys.filter((key) => bucketOf(key, 4) !== bucketOf(key, 5)).length;

    // Optimal remap for 4 -> 5 buckets is 1/5 of all keys.
    expect(moved / keys.length).toBeGreaterThan(0.17);
    expect(moved / keys.length).toBeLessThan(0.23);
  });

  it('never remaps a key to a bucket it did not need to visit', () => {
    const key = hashKey('stable-key');
    const before = jumpHash(key, 7);
    const after = jumpHash(key, 8);

    expect(after === before || after === 7).toBe(true);
  });

  it('rejects an invalid bucket count', () => {
    expect(() => jumpHash(1n, 0)).toThrow(/positive integer/);
    expect(() => jumpHash(1n, -3)).toThrow(/positive integer/);
  });
});
