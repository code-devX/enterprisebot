/**
 * Binary min-heap keyed by due time, driving every deferred retry in the service
 * (change stream reconnects and failed notification writes).
 *
 * Giving each retry its own `setTimeout` makes the number of live timers grow
 * with the backlog, and Node has to sort them internally anyway. One heap plus a
 * single timer armed to the earliest due item is O(log n) per schedule, O(1) to
 * find the next due item, and keeps exactly one timer alive regardless of depth.
 *
 * Backoff uses decorrelated jitter (`random(base, prev * 3)`, capped), which
 * spreads reconnect storms better than plain exponential backoff when many
 * workers lose the same upstream at the same instant.
 */

export interface RetryTask {
  readonly id: string;
  readonly run: () => void | Promise<void>;
  attempt: number;
  dueAtMs: number;
}

export interface BackoffOptions {
  readonly baseMs?: number;
  readonly maxMs?: number;
  readonly maxAttempts?: number;
}

export class RetryScheduler {
  private readonly heap: RetryTask[] = [];
  private readonly positions = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private readonly baseMs: number;
  private readonly maxMs: number;
  private readonly maxAttempts: number;

  constructor(options: BackoffOptions = {}, private readonly now: () => number = Date.now) {
    this.baseMs = options.baseMs ?? 250;
    this.maxMs = options.maxMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 12;
  }

  get size(): number {
    return this.heap.length;
  }

  get nextDueAtMs(): number | undefined {
    return this.heap[0]?.dueAtMs;
  }

  /**
   * Queues `run` for its next attempt. Re-scheduling an existing id advances its
   * attempt counter instead of adding a second entry.
   */
  schedule(id: string, run: () => void | Promise<void>, attempt = 0): boolean {
    if (attempt >= this.maxAttempts) return false;

    const delay = this.backoffFor(attempt);
    const existingIndex = this.positions.get(id);
    if (existingIndex !== undefined) {
      const task = this.heap[existingIndex]!;
      task.attempt = attempt;
      task.dueAtMs = this.now() + delay;
      this.siftDown(this.siftUp(existingIndex));
    } else {
      const task: RetryTask = { id, run, attempt, dueAtMs: this.now() + delay };
      this.heap.push(task);
      this.positions.set(id, this.heap.length - 1);
      this.siftUp(this.heap.length - 1);
    }

    this.arm();
    return true;
  }

  cancel(id: string): boolean {
    const index = this.positions.get(id);
    if (index === undefined) return false;
    this.removeAt(index);
    this.arm();
    return true;
  }

  /** Runs every task whose due time has passed. Exposed for deterministic tests. */
  async runDue(): Promise<number> {
    let executed = 0;
    while (this.heap.length > 0 && this.heap[0]!.dueAtMs <= this.now()) {
      const task = this.removeAt(0)!;
      executed += 1;
      try {
        await task.run();
      } catch {
        this.schedule(task.id, task.run, task.attempt + 1);
      }
    }
    this.arm();
    return executed;
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.heap.length = 0;
    this.positions.clear();
  }

  backoffFor(attempt: number): number {
    const ceiling = Math.min(this.maxMs, this.baseMs * 3 ** attempt);
    return Math.floor(this.baseMs + Math.random() * Math.max(1, ceiling - this.baseMs));
  }

  private arm(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const next = this.heap[0];
    if (!next) return;
    const delay = Math.max(0, next.dueAtMs - this.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runDue();
    }, delay);
    this.timer.unref?.();
  }

  private removeAt(index: number): RetryTask | undefined {
    const task = this.heap[index];
    if (!task) return undefined;
    this.positions.delete(task.id);

    const last = this.heap.pop()!;
    if (index < this.heap.length) {
      this.heap[index] = last;
      this.positions.set(last.id, index);
      this.siftDown(this.siftUp(index));
    }
    return task;
  }

  private siftUp(start: number): number {
    let index = start;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.heap[parent]!.dueAtMs <= this.heap[index]!.dueAtMs) break;
      this.swap(parent, index);
      index = parent;
    }
    return index;
  }

  private siftDown(start: number): number {
    let index = start;
    const length = this.heap.length;
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (left < length && this.heap[left]!.dueAtMs < this.heap[smallest]!.dueAtMs) smallest = left;
      if (right < length && this.heap[right]!.dueAtMs < this.heap[smallest]!.dueAtMs) smallest = right;
      if (smallest === index) return index;
      this.swap(smallest, index);
      index = smallest;
    }
  }

  private swap(a: number, b: number): void {
    const left = this.heap[a]!;
    const right = this.heap[b]!;
    this.heap[a] = right;
    this.heap[b] = left;
    this.positions.set(right.id, a);
    this.positions.set(left.id, b);
  }
}
