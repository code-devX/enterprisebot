/**
 * Counting-free Bloom filter over a packed Uint32Array, used as the idempotency
 * pre-filter in the delivery engine.
 *
 * A change stream resumed from a checkpoint can legitimately replay events that
 * were already delivered, so every `(eventId, userId)` pair has to be checked.
 * Checking against Mongo costs a round trip per pair; the filter answers "I have
 * definitely not seen this" in O(k) bit probes with no I/O, and only the small
 * fraction of positives pay for the exact lookup. False positives cost one
 * unnecessary read, never a lost or duplicated notification, because the exact
 * check behind the filter is authoritative.
 *
 * Sizing follows m = -n·ln(p)/ln(2)^2 and k = (m/n)·ln2. Hashes are derived with
 * the Kirsch-Mitzenmacher trick: two independent 32-bit FNV-1a variants combined
 * as h1 + i·h2, which matches k independent hashes in false-positive rate while
 * computing only two.
 */

const FNV_OFFSET_A = 0x811c9dc5;
const FNV_OFFSET_B = 0x01000193;
const FNV_PRIME = 0x01000193;

export class BloomFilter {
  private readonly bits: Uint32Array;
  readonly bitCount: number;
  readonly hashCount: number;
  private inserted = 0;

  constructor(expectedItems: number, falsePositiveRate = 0.01) {
    if (expectedItems <= 0) throw new Error('expectedItems must be positive');
    if (falsePositiveRate <= 0 || falsePositiveRate >= 1) {
      throw new Error('falsePositiveRate must be between 0 and 1');
    }
    const ln2 = Math.LN2;
    const bitCount = Math.ceil((-expectedItems * Math.log(falsePositiveRate)) / (ln2 * ln2));
    this.bitCount = Math.max(64, bitCount);
    this.hashCount = Math.max(1, Math.round((this.bitCount / expectedItems) * ln2));
    this.bits = new Uint32Array(Math.ceil(this.bitCount / 32));
  }

  get count(): number {
    return this.inserted;
  }

  /** Estimated current false-positive rate, from the observed load factor. */
  get saturation(): number {
    const filled = (this.hashCount * this.inserted) / this.bitCount;
    return (1 - Math.exp(-filled)) ** this.hashCount;
  }

  add(key: string): void {
    const [h1, h2] = hashPair(key);
    for (let i = 0; i < this.hashCount; i += 1) {
      const bit = this.bitIndex(h1, h2, i);
      this.bits[bit >>> 5]! |= 1 << (bit & 31);
    }
    this.inserted += 1;
  }

  /** False only when the key was certainly never added. */
  mightContain(key: string): boolean {
    const [h1, h2] = hashPair(key);
    for (let i = 0; i < this.hashCount; i += 1) {
      const bit = this.bitIndex(h1, h2, i);
      if ((this.bits[bit >>> 5]! & (1 << (bit & 31))) === 0) return false;
    }
    return true;
  }

  /** Adds the key and reports whether it was already (probably) present. */
  addIfAbsent(key: string): boolean {
    if (this.mightContain(key)) return false;
    this.add(key);
    return true;
  }

  reset(): void {
    this.bits.fill(0);
    this.inserted = 0;
  }

  private bitIndex(h1: number, h2: number, i: number): number {
    return ((h1 + Math.imul(i, h2)) >>> 0) % this.bitCount;
  }
}

function hashPair(key: string): [number, number] {
  let a = FNV_OFFSET_A;
  let b = FNV_OFFSET_B;
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    a = Math.imul(a ^ code, FNV_PRIME);
    b = Math.imul(b ^ (code + i), FNV_PRIME) ^ (b >>> 7);
  }
  return [a >>> 0, ((b >>> 0) | 1) >>> 0];
}
