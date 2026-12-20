// electron/lib/limit.js — the semaphore that caps concurrent git processes.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createLimiter } from '../../electron/lib/limit.js';

describe('createLimiter', () => {
  test('never runs more than max tasks at once, and runs all of them', async () => {
    const run = createLimiter(3);
    let active = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        run(async () => {
          active++;
          peak = Math.max(peak, active);
          await sleep(5 + (i % 4));
          active--;
          return i;
        })
      )
    );
    assert.equal(peak, 3);
    assert.equal(run.stats.peak, 3);
    assert.deepEqual(results, Array.from({ length: 20 }, (_, i) => i));
  });

  test('a rejected task frees its slot and rejects only its own caller', async () => {
    const run = createLimiter(1);
    const failing = run(async () => {
      throw new Error('boom');
    });
    const next = run(async () => 'still runs');
    await assert.rejects(failing, /boom/);
    assert.equal(await next, 'still runs');
    assert.equal(run.active(), 0);
  });

  test('a synchronous throw is turned into a rejection', async () => {
    const run = createLimiter(2);
    await assert.rejects(run(() => { throw new Error('sync'); }), /sync/);
  });

  test('tasks start in the order they were queued', async () => {
    const run = createLimiter(1);
    const order = [];
    await Promise.all([1, 2, 3].map((n) => run(async () => order.push(n))));
    assert.deepEqual(order, [1, 2, 3]);
  });

  test('a limit below 1 is refused', () => {
    assert.throws(() => createLimiter(0));
    assert.throws(() => createLimiter(1.5));
  });
});
