// Worker thread for lib/passwordHash.ts: runs bcrypt (bcryptjs — the same
// library, cost and $2b$ hash format as always) off the main event loop.
// Plain JavaScript on purpose: a worker is started from this file directly,
// in development (tsx) and production alike, with no TypeScript loader.
import { parentPort } from 'node:worker_threads';
import { compareSync, hashSync } from 'bcryptjs';

parentPort.on('message', ({ id, op, password, rounds, hash }) => {
  try {
    const result = op === 'hash' ? hashSync(password, rounds) : compareSync(password, hash);
    parentPort.postMessage({ id, result });
  } catch (err) {
    parentPort.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
});
