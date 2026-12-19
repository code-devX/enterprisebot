/**
 * Hybrid logical clock (Kulkarni et al., 2014).
 *
 * Change streams can emit several events inside the same millisecond, and the
 * service may be restarted or scaled out. A plain wall clock cannot order those
 * events and a plain Lamport counter cannot be compared against a timestamp the
 * client already holds. An HLC keeps both: wall time that stays within clock
 * drift of real time, plus a counter that breaks ties deterministically.
 *
 * Timestamps encode to a fixed-width lexicographically sortable string, so the
 * same value is the Mongo sort key, the client replay cursor and the log field
 * without any conversion.
 */

export interface HlcTimestamp {
  readonly wallMs: number;
  readonly counter: number;
}

const COUNTER_BITS = 16;
const MAX_COUNTER = (1 << COUNTER_BITS) - 1;
const WALL_HEX_WIDTH = 12;
const COUNTER_HEX_WIDTH = 4;

export class HybridLogicalClock {
  private wallMs = 0;
  private counter = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** Advances the clock for a locally generated event. */
  tick(): HlcTimestamp {
    const physical = this.now();
    if (physical > this.wallMs) {
      this.wallMs = physical;
      this.counter = 0;
    } else if (this.counter >= MAX_COUNTER) {
      this.wallMs += 1;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return { wallMs: this.wallMs, counter: this.counter };
  }

  /** Merges a timestamp observed from another process or a restored checkpoint. */
  observe(remote: HlcTimestamp): HlcTimestamp {
    const physical = this.now();
    const wallMs = Math.max(physical, this.wallMs, remote.wallMs);

    if (wallMs === this.wallMs && wallMs === remote.wallMs) {
      this.counter = Math.max(this.counter, remote.counter) + 1;
    } else if (wallMs === this.wallMs) {
      this.counter += 1;
    } else if (wallMs === remote.wallMs) {
      this.counter = remote.counter + 1;
    } else {
      this.counter = 0;
    }

    this.wallMs = wallMs;
    return { wallMs: this.wallMs, counter: this.counter };
  }

  current(): HlcTimestamp {
    return { wallMs: this.wallMs, counter: this.counter };
  }
}

export function encodeHlc(ts: HlcTimestamp): string {
  const wall = ts.wallMs.toString(16).padStart(WALL_HEX_WIDTH, '0');
  const counter = ts.counter.toString(16).padStart(COUNTER_HEX_WIDTH, '0');
  return `${wall}${counter}`;
}

export function decodeHlc(encoded: string): HlcTimestamp {
  if (!/^[0-9a-f]{16}$/.test(encoded)) {
    throw new Error(`malformed hlc timestamp: ${encoded}`);
  }
  return {
    wallMs: Number.parseInt(encoded.slice(0, WALL_HEX_WIDTH), 16),
    counter: Number.parseInt(encoded.slice(WALL_HEX_WIDTH), 16),
  };
}

export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.wallMs !== b.wallMs) return a.wallMs < b.wallMs ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  return 0;
}
