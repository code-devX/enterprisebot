import { describe, expect, it } from 'vitest';
import { RingBuffer } from '../../src/core/ring-buffer.js';
import { TokenBucket } from '../../src/core/token-bucket.js';
import { LruCache } from '../../src/core/lru-cache.js';

describe('RingBuffer', () => {
  it('preserves order while within capacity', () => {
    const buffer = new RingBuffer<number>(4);
    [1, 2, 3].forEach((value) => buffer.push(value));

    expect(buffer.size).toBe(3);
    expect(buffer.drain()).toEqual([1, 2, 3]);
    expect(buffer.isEmpty).toBe(true);
  });

  it('evicts the oldest item and records the lag once full', () => {
    const buffer = new RingBuffer<number>(3);
    expect([1, 2, 3].every((value) => buffer.push(value))).toBe(true);

    expect(buffer.push(4)).toBe(false);
    expect(buffer.hasLagged).toBe(true);
    expect(buffer.droppedCount).toBe(1);
    expect(buffer.drain()).toEqual([2, 3, 4]);
  });

  it('wraps around the backing array without losing items', () => {
    const buffer = new RingBuffer<number>(3);
    buffer.push(1);
    buffer.push(2);
    expect(buffer.shift()).toBe(1);
    buffer.push(3);
    buffer.push(4);

    expect(buffer.drain()).toEqual([2, 3, 4]);
  });

  it('clears the lag flag once it has been acknowledged', () => {
    const buffer = new RingBuffer<number>(1);
    buffer.push(1);
    buffer.push(2);

    expect(buffer.acknowledgeLag()).toBe(1);
    expect(buffer.hasLagged).toBe(false);
  });

  it('drains at most the requested number of items', () => {
    const buffer = new RingBuffer<number>(5);
    [1, 2, 3, 4].forEach((value) => buffer.push(value));

    expect(buffer.drain(2)).toEqual([1, 2]);
    expect(buffer.size).toBe(2);
  });

  it('rejects a non-positive capacity', () => {
    expect(() => new RingBuffer<number>(0)).toThrow(/positive integer/);
    expect(() => new RingBuffer<number>(2.5)).toThrow(/positive integer/);
  });
});

describe('TokenBucket', () => {
  it('allows a burst up to capacity then refuses', () => {
    const bucket = new TokenBucket(3, 1, () => 0);

    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(false);
  });

  it('refills in proportion to elapsed time', () => {
    let now = 0;
    const bucket = new TokenBucket(5, 10, () => now);
    for (let i = 0; i < 5; i += 1) bucket.tryRemove();
    expect(bucket.tryRemove()).toBe(false);

    now = 300;
    expect(bucket.available).toBe(3);
    expect(bucket.tryRemove(3)).toBe(true);
  });

  it('never accumulates beyond its burst size', () => {
    let now = 0;
    const bucket = new TokenBucket(4, 10, () => now);
    now = 60_000;

    expect(bucket.available).toBe(4);
  });

  it('reports how long until the next token is available', () => {
    let now = 0;
    const bucket = new TokenBucket(1, 2, () => now);
    bucket.tryRemove();

    expect(bucket.retryAfterMs()).toBe(500);
    now = 500;
    expect(bucket.retryAfterMs()).toBe(0);
  });

  it('rejects invalid configuration', () => {
    expect(() => new TokenBucket(0, 1)).toThrow(/positive/);
    expect(() => new TokenBucket(1, 0)).toThrow(/positive/);
  });
});

describe('LruCache', () => {
  it('evicts the least recently used entry', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);

    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe(2);
    expect(cache.get('c')).toBe(3);
  });

  it('counts a read as recent use', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a');
    cache.set('c', 3);

    expect(cache.get('a')).toBe(1);
    expect(cache.get('b')).toBeUndefined();
  });

  it('updates in place without growing', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('a', 1);
    cache.set('a', 9);

    expect(cache.size).toBe(1);
    expect(cache.get('a')).toBe(9);
  });

  it('removes an entry and relinks its neighbours', () => {
    const cache = new LruCache<string, number>(3);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);

    expect(cache.delete('b')).toBe(true);
    expect(cache.size).toBe(2);
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
  });

  it('tracks hits and misses', () => {
    const cache = new LruCache<string, number>(2);
    cache.set('a', 1);
    cache.get('a');
    cache.get('missing');

    expect(cache.stats).toMatchObject({ hits: 1, misses: 1, size: 1, capacity: 2 });
  });

  it('holds exactly capacity entries under sustained churn', () => {
    const cache = new LruCache<number, number>(64);
    for (let i = 0; i < 10_000; i += 1) cache.set(i, i);

    expect(cache.size).toBe(64);
    expect(cache.get(9_999)).toBe(9_999);
    expect(cache.get(0)).toBeUndefined();
  });
});
