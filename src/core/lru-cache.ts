/**
 * LRU cache backed by a hash map plus an intrusive doubly linked list, giving
 * O(1) get, set and eviction.
 *
 * Two uses in this service:
 *   - the previous document snapshot per team, so a before/after field diff can
 *     be produced even when the cluster has no pre-images configured
 *   - resolved team documents, so building a notification payload for a thousand
 *     matched subscribers does not become a thousand reads
 *
 * JavaScript's `Map` preserves insertion order, so an LRU can be faked with
 * delete-then-set. That is O(1) amortised but rehashes on every hit; the linked
 * list keeps hot-path reads allocation free, which matters when every change
 * event touches the cache.
 */

interface Node<K, V> {
  key: K;
  value: V;
  prev: Node<K, V> | null;
  next: Node<K, V> | null;
}

export class LruCache<K, V> {
  private readonly index = new Map<K, Node<K, V>>();
  private head: Node<K, V> | null = null;
  private tail: Node<K, V> | null = null;
  private hits = 0;
  private misses = 0;

  constructor(readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error('lru capacity must be a positive integer');
    }
  }

  get size(): number {
    return this.index.size;
  }

  get stats(): { hits: number; misses: number; size: number; capacity: number } {
    return { hits: this.hits, misses: this.misses, size: this.index.size, capacity: this.capacity };
  }

  get(key: K): V | undefined {
    const node = this.index.get(key);
    if (!node) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    this.moveToFront(node);
    return node.value;
  }

  has(key: K): boolean {
    return this.index.has(key);
  }

  set(key: K, value: V): void {
    const existing = this.index.get(key);
    if (existing) {
      existing.value = value;
      this.moveToFront(existing);
      return;
    }

    const node: Node<K, V> = { key, value, prev: null, next: this.head };
    if (this.head) this.head.prev = node;
    this.head = node;
    this.tail ??= node;
    this.index.set(key, node);

    if (this.index.size > this.capacity) this.evict();
  }

  delete(key: K): boolean {
    const node = this.index.get(key);
    if (!node) return false;
    this.unlink(node);
    this.index.delete(key);
    return true;
  }

  clear(): void {
    this.index.clear();
    this.head = null;
    this.tail = null;
  }

  private evict(): void {
    if (!this.tail) return;
    const victim = this.tail;
    this.unlink(victim);
    this.index.delete(victim.key);
  }

  private moveToFront(node: Node<K, V>): void {
    if (this.head === node) return;
    this.unlink(node);
    node.prev = null;
    node.next = this.head;
    if (this.head) this.head.prev = node;
    this.head = node;
    this.tail ??= node;
  }

  private unlink(node: Node<K, V>): void {
    if (node.prev) node.prev.next = node.next;
    else if (this.head === node) this.head = node.next;
    if (node.next) node.next.prev = node.prev;
    else if (this.tail === node) this.tail = node.prev;
    node.prev = null;
    node.next = null;
  }
}
