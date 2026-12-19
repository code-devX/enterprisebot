import { describe, expect, it } from 'vitest';
import {
  HybridLogicalClock,
  compareHlc,
  decodeHlc,
  encodeHlc,
} from '../../src/core/hybrid-logical-clock.js';

describe('HybridLogicalClock', () => {
  it('advances the counter for events inside the same millisecond', () => {
    const clock = new HybridLogicalClock(() => 1_000);

    expect(clock.tick()).toEqual({ wallMs: 1_000, counter: 0 });
    expect(clock.tick()).toEqual({ wallMs: 1_000, counter: 1 });
    expect(clock.tick()).toEqual({ wallMs: 1_000, counter: 2 });
  });

  it('resets the counter when physical time moves forward', () => {
    let now = 1_000;
    const clock = new HybridLogicalClock(() => now);
    clock.tick();
    now = 1_001;

    expect(clock.tick()).toEqual({ wallMs: 1_001, counter: 0 });
  });

  it('never moves backwards when the wall clock does', () => {
    let now = 5_000;
    const clock = new HybridLogicalClock(() => now);
    const first = clock.tick();
    now = 4_000;
    const second = clock.tick();

    expect(compareHlc(second, first)).toBe(1);
    expect(second.wallMs).toBe(5_000);
  });

  it('produces a strictly increasing sequence under a frozen clock', () => {
    const clock = new HybridLogicalClock(() => 2_000);
    const stamps = Array.from({ length: 500 }, () => clock.tick());

    for (let i = 1; i < stamps.length; i += 1) {
      expect(compareHlc(stamps[i]!, stamps[i - 1]!)).toBe(1);
    }
  });

  it('overflows into the next millisecond when the counter is exhausted', () => {
    const clock = new HybridLogicalClock(() => 1_000);
    for (let i = 0; i <= 0xffff; i += 1) clock.tick();

    expect(clock.tick()).toEqual({ wallMs: 1_001, counter: 0 });
  });

  it('moves past a remote timestamp it observes', () => {
    const clock = new HybridLogicalClock(() => 1_000);
    const merged = clock.observe({ wallMs: 9_000, counter: 7 });

    expect(merged.wallMs).toBe(9_000);
    expect(merged.counter).toBe(8);
    expect(compareHlc(clock.tick(), merged)).toBe(1);
  });

  it('breaks a tie against a remote stamp in the same millisecond', () => {
    const clock = new HybridLogicalClock(() => 1_000);
    clock.tick();
    clock.tick();

    expect(clock.observe({ wallMs: 1_000, counter: 5 })).toEqual({ wallMs: 1_000, counter: 6 });
  });
});

describe('hlc encoding', () => {
  it('round trips through its string form', () => {
    const stamp = { wallMs: Date.now(), counter: 42 };
    expect(decodeHlc(encodeHlc(stamp))).toEqual(stamp);
  });

  it('sorts lexicographically in the same order as it compares', () => {
    const clock = new HybridLogicalClock(() => 1_700_000_000_000);
    const stamps = Array.from({ length: 200 }, () => clock.tick());
    const encoded = stamps.map(encodeHlc);

    expect([...encoded].sort()).toEqual(encoded);
  });

  it('rejects a malformed stamp', () => {
    expect(() => decodeHlc('not-a-stamp')).toThrow(/malformed/);
    expect(() => decodeHlc('abc')).toThrow(/malformed/);
  });
});
