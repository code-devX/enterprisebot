/**
 * Jump consistent hash (Lamping & Veach, 2014).
 *
 * Each process watches only the documents whose bucket equals its own shard
 * index, which is what lets more than one instance run against the same change
 * stream without delivering the same event twice.
 *
 * Ring-based consistent hashing needs a sorted structure of virtual nodes:
 * O(log n) lookups and megabytes of state for a good key distribution. Jump hash
 * needs no state at all, runs in O(ln buckets), distributes within a fraction of
 * a percent of uniform, and moves only the optimal 1/n keys when the bucket
 * count changes - which is exactly the behaviour wanted when a worker joins or
 * leaves.
 */

const MULTIPLIER = 2862933555777941757n;
const INCREMENT = 1n;
const MASK_64 = (1n << 64n) - 1n;
const TWO_31 = 2147483648n;

export function jumpHash(key: bigint, buckets: number): number {
  if (!Number.isInteger(buckets) || buckets <= 0) {
    throw new Error('bucket count must be a positive integer');
  }

  let state = BigInt.asUintN(64, key);
  let candidate = -1;
  let next = 0;

  while (next < buckets) {
    candidate = next;
    state = (state * MULTIPLIER + INCREMENT) & MASK_64;
    const high = (state >> 33n) + 1n;
    next = Number((BigInt(candidate + 1) * TWO_31) / high);
  }

  return candidate;
}

/** Stable 64-bit digest of a string key, for feeding `jumpHash`. */
export function hashKey(value: string): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash ^ BigInt(value.charCodeAt(i))) * prime) & MASK_64;
  }
  return hash;
}

export function bucketOf(value: string, buckets: number): number {
  return jumpHash(hashKey(value), buckets);
}
