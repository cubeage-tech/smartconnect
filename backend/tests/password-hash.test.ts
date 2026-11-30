import bcryptjs from 'bcryptjs';
import { describe, expect, it } from 'vitest';
import { bcrypt, passwordPoolSize } from '../lib/passwordHash';

/**
 * lib/passwordHash: bcrypt on worker threads. Same library, cost and format
 * as before — so every stored hash keeps working and new hashes are ordinary
 * bcrypt — but the ~250 ms of CPU per hash no longer stalls the event loop
 * (the launch load test's bottleneck).
 */
describe('password hashing on worker threads', () => {
  it('produces ordinary bcrypt hashes at the given cost, compatible with bcryptjs both ways', async () => {
    const hash = await bcrypt.hash('Correct-Horse-1', 12);
    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    expect(bcryptjs.compareSync('Correct-Horse-1', hash)).toBe(true);
    expect(await bcrypt.compare('Correct-Horse-1', hash)).toBe(true);
    expect(await bcrypt.compare('wrong', hash)).toBe(false);

    // A hash made the old way (in-process bcryptjs) verifies here.
    const stored = bcryptjs.hashSync('Stored-Before-1', 10);
    expect(await bcrypt.compare('Stored-Before-1', stored)).toBe(true);
    expect(await bcrypt.compare('Stored-Before-2', stored)).toBe(false);
  });

  it('keeps the event loop free while hashing (timers still fire on time)', async () => {
    const jobs = Array.from({ length: Math.max(2, passwordPoolSize) }, (_, i) => bcrypt.hash(`load-${i}`, 12));
    // Sample timer lateness while the hashes run: in-process bcryptjs would block for ~100 ms chunks.
    let worst = 0;
    let done = false;
    const sampler = (async () => {
      while (!done) {
        const start = performance.now();
        await new Promise((resolve) => setTimeout(resolve, 5));
        worst = Math.max(worst, performance.now() - start - 5);
      }
    })();
    const hashes = await Promise.all(jobs);
    done = true;
    await sampler;
    expect(new Set(hashes).size).toBe(jobs.length);
    expect(worst, `worst timer delay ${worst.toFixed(1)} ms`).toBeLessThan(60);
  });

  it('a stored value that is not a bcrypt hash never matches (as with in-process bcryptjs), and later calls still work', async () => {
    expect(await bcrypt.compare('x', 'not-a-bcrypt-hash')).toBe(false);
    expect(await bcrypt.compare('x', '!disabled-account')).toBe(false);
    expect(await bcrypt.compare('ok', await bcrypt.hash('ok', 4))).toBe(true);
  });

  it('runs many concurrent requests to completion (queued beyond the pool size)', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => bcrypt.hash(`p${i}`, 4).then((h) => bcrypt.compare(`p${i}`, h))));
    expect(results.every(Boolean)).toBe(true);
  });
});
