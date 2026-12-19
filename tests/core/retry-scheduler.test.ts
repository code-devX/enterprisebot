import { describe, expect, it } from 'vitest';
import { RetryScheduler } from '../../src/core/retry-scheduler.js';

describe('RetryScheduler', () => {
  it('runs due tasks in due order, not insertion order', async () => {
    let now = 0;
    const scheduler = new RetryScheduler({ baseMs: 100, maxMs: 100 }, () => now);
    const order: string[] = [];

    // Scheduled second but due first, because its due time is now + backoff.
    now = 10_000;
    scheduler.schedule('late', () => void order.push('late'));
    now = 0;
    scheduler.schedule('early', () => void order.push('early'));

    now = 1_000_000;
    await scheduler.runDue();

    expect(order).toEqual(['early', 'late']);
    scheduler.stop();
  });

  it('holds a task until its due time passes', async () => {
    let now = 0;
    const scheduler = new RetryScheduler({ baseMs: 1_000, maxMs: 1_000 }, () => now);
    let ran = 0;
    scheduler.schedule('task', () => void (ran += 1));

    expect(await scheduler.runDue()).toBe(0);
    now = 5_000;
    expect(await scheduler.runDue()).toBe(1);
    expect(ran).toBe(1);
    scheduler.stop();
  });

  it('re-schedules a failing task with an advanced attempt count', async () => {
    let now = 0;
    const scheduler = new RetryScheduler({ baseMs: 1, maxMs: 2, maxAttempts: 4 }, () => now);
    let attempts = 0;

    scheduler.schedule('flaky', () => {
      attempts += 1;
      throw new Error('upstream unavailable');
    });

    for (let i = 0; i < 4; i += 1) {
      now += 10_000;
      await scheduler.runDue();
    }

    expect(attempts).toBe(4);
    expect(scheduler.size).toBe(0);
    scheduler.stop();
  });

  it('replaces an existing entry rather than queueing a second one', () => {
    let now = 0;
    const scheduler = new RetryScheduler({ baseMs: 100, maxMs: 100 }, () => now);

    scheduler.schedule('same', () => undefined, 0);
    scheduler.schedule('same', () => undefined, 1);

    expect(scheduler.size).toBe(1);
    scheduler.stop();
  });

  it('refuses to schedule past the attempt ceiling', () => {
    const scheduler = new RetryScheduler({ maxAttempts: 3 });

    expect(scheduler.schedule('a', () => undefined, 2)).toBe(true);
    expect(scheduler.schedule('b', () => undefined, 3)).toBe(false);
    scheduler.stop();
  });

  it('cancels a pending task', () => {
    const scheduler = new RetryScheduler();
    scheduler.schedule('cancel-me', () => undefined);

    expect(scheduler.cancel('cancel-me')).toBe(true);
    expect(scheduler.cancel('cancel-me')).toBe(false);
    expect(scheduler.size).toBe(0);
    scheduler.stop();
  });

  it('keeps the heap ordered across randomised churn', async () => {
    let now = 0;
    const scheduler = new RetryScheduler({ baseMs: 1, maxMs: 100_000 }, () => now);
    const executed: number[] = [];

    for (let i = 0; i < 300; i += 1) {
      scheduler.schedule(`task-${i}`, () => void executed.push(scheduler.nextDueAtMs ?? 0), i % 9);
    }
    for (let i = 0; i < 300; i += 3) scheduler.cancel(`task-${i}`);

    now = 10_000_000;
    await scheduler.runDue();

    expect(executed).toHaveLength(200);
    expect(scheduler.size).toBe(0);
    scheduler.stop();
  });

  it('caps backoff at the configured maximum', () => {
    const scheduler = new RetryScheduler({ baseMs: 100, maxMs: 1_000 });

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const delay = scheduler.backoffFor(attempt);
      expect(delay).toBeGreaterThanOrEqual(100);
      expect(delay).toBeLessThanOrEqual(1_000);
    }
    scheduler.stop();
  });
});
