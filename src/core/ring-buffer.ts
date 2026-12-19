/**
 * Fixed-capacity circular buffer used as the per-connection outbound queue.
 *
 * A socket that stops reading must not be able to grow the server's heap, so the
 * queue is bounded. When it overflows the oldest event is dropped and the buffer
 * records that it fell behind; the gateway then tells the client to resync from
 * the durable notification log instead of trying to replay a gap it no longer
 * holds. This is the same contract as a Redis stream consumer or a Postgres
 * replication slot, and it keeps memory bounded at O(capacity) per connection.
 *
 *   push / shift   O(1), no array reallocation
 *   space          O(capacity)
 */
export class RingBuffer<T> {
  private readonly slots: (T | undefined)[];
  private head = 0;
  private count = 0;
  private dropped = 0;

  constructor(readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error('ring buffer capacity must be a positive integer');
    }
    this.slots = new Array<T | undefined>(capacity);
  }

  get size(): number {
    return this.count;
  }

  get isEmpty(): boolean {
    return this.count === 0;
  }

  get isFull(): boolean {
    return this.count === this.capacity;
  }

  /** True once at least one item has been evicted without being read. */
  get hasLagged(): boolean {
    return this.dropped > 0;
  }

  get droppedCount(): number {
    return this.dropped;
  }

  /** Appends an item, evicting the oldest one when the buffer is full. */
  push(item: T): boolean {
    const tail = (this.head + this.count) % this.capacity;
    if (this.isFull) {
      this.slots[tail] = item;
      this.head = (this.head + 1) % this.capacity;
      this.dropped += 1;
      return false;
    }
    this.slots[tail] = item;
    this.count += 1;
    return true;
  }

  shift(): T | undefined {
    if (this.count === 0) return undefined;
    const item = this.slots[this.head];
    this.slots[this.head] = undefined;
    this.head = (this.head + 1) % this.capacity;
    this.count -= 1;
    return item;
  }

  /** Removes and returns everything currently queued, oldest first. */
  drain(limit = this.count): T[] {
    const batch: T[] = [];
    const take = Math.min(limit, this.count);
    for (let i = 0; i < take; i += 1) {
      batch.push(this.shift()!);
    }
    return batch;
  }

  clear(): void {
    this.slots.fill(undefined);
    this.head = 0;
    this.count = 0;
  }

  acknowledgeLag(): number {
    const dropped = this.dropped;
    this.dropped = 0;
    return dropped;
  }
}
