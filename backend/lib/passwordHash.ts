import bcryptjs from 'bcryptjs';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

/**
 * Password hashing off the main event loop.
 *
 * bcryptjs is pure JavaScript: at cost 12 one hash or comparison is ~250 ms
 * of CPU, and run on the main thread it stalls every other request for that
 * long. The launch load test showed it plainly — 300 simulated people with
 * sign-ins and sign-ups: p95 2.35 s, event-loop delay up to 1 s; the same
 * load without password work: p95 11 ms. Here the same library, cost and hash
 * format ($2b$, compatible both ways with every stored hash) run in a small
 * pool of worker threads (lib/passwordWorker.mjs), so the event loop keeps
 * serving requests and, on a machine with several cores, hashes run in
 * parallel. Nothing about password security changes.
 *
 * `bcrypt.hash` / `bcrypt.compare` have bcryptjs's async signatures, so call
 * sites only change their import. If worker threads cannot start (an
 * unusual runtime), it falls back to bcryptjs in-process, as before.
 *
 * Pool size: PASSWORD_HASH_THREADS, else the number of cores minus one
 * (at least 1, at most 4).
 */

type Task = { op: 'hash'; password: string; rounds: number } | { op: 'compare'; password: string; hash: string };
type Pending = { resolve: (value: string | boolean) => void; reject: (err: Error) => void };

const WORKER_URL = new URL('./passwordWorker.mjs', import.meta.url);
const POOL_SIZE = (() => {
  const configured = Number(process.env.PASSWORD_HASH_THREADS);
  if (Number.isInteger(configured) && configured > 0) return Math.min(configured, 16);
  return Math.min(4, Math.max(1, availableParallelism() - 1));
})();

class PasswordPool {
  private workers: { worker: Worker; busy: number | null }[] = [];
  private queue: { id: number; task: Task }[] = [];
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private broken = false;

  private spawn() {
    const worker = new Worker(WORKER_URL);
    // Idle workers never keep the process (or a test run) alive.
    worker.unref();
    const slot = { worker, busy: null as number | null };
    worker.on('message', ({ id, result, error }: { id: number; result?: string | boolean; error?: string }) => {
      const pending = this.pending.get(id);
      this.pending.delete(id);
      slot.busy = null;
      worker.unref(); // idle again; dispatch() refs it if it gets another job
      if (pending) {
        if (error !== undefined) pending.reject(new Error(error));
        else pending.resolve(result as string | boolean);
      }
      this.dispatch();
    });
    const fail = (err: Error) => {
      // The job it was running fails; the worker is replaced for the next ones.
      if (slot.busy !== null) {
        this.pending.get(slot.busy)?.reject(err);
        this.pending.delete(slot.busy);
      }
      this.workers = this.workers.filter((w) => w !== slot);
      this.dispatch();
    };
    worker.on('error', fail);
    worker.on('exit', (code) => {
      if (this.workers.includes(slot)) fail(new Error(`password worker exited (${code})`));
    });
    this.workers.push(slot);
    return slot;
  }

  private dispatch() {
    while (this.queue.length) {
      let slot = this.workers.find((w) => w.busy === null);
      if (!slot && this.workers.length < POOL_SIZE) {
        try {
          slot = this.spawn();
        } catch {
          this.broken = true;
          break;
        }
      }
      if (!slot) return;
      const { id, task } = this.queue.shift()!;
      slot.busy = id;
      slot.worker.ref(); // keep the process alive while a job is in flight
      slot.worker.postMessage({ id, ...task });
    }
    // Could not start any worker: run what is queued in-process (bcryptjs async), as before.
    if (this.broken) {
      for (const { id, task } of this.queue.splice(0)) {
        const pending = this.pending.get(id)!;
        this.pending.delete(id);
        (task.op === 'hash' ? bcryptjs.hash(task.password, task.rounds) : bcryptjs.compare(task.password, task.hash)).then(pending.resolve, pending.reject);
      }
    }
  }

  run<T extends string | boolean>(task: Task): Promise<T> {
    if (this.broken) {
      return (task.op === 'hash' ? bcryptjs.hash(task.password, task.rounds) : bcryptjs.compare(task.password, task.hash)) as Promise<T>;
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as Pending['resolve'], reject });
      this.queue.push({ id, task });
      this.dispatch();
    });
  }

  /** For tests and shutdown: stops every worker (they are started again on demand). */
  async close() {
    const workers = this.workers.splice(0);
    await Promise.all(workers.map(({ worker }) => worker.terminate()));
  }
}

const pool = new PasswordPool();

export const bcrypt = {
  /** bcrypt hash at the given cost (the app uses 12), computed on a worker thread. */
  hash: (password: string, rounds: number) => pool.run<string>({ op: 'hash', password, rounds }),
  /** Whether `password` matches the bcrypt `hash`, computed on a worker thread. */
  compare: (password: string, hash: string) => pool.run<boolean>({ op: 'compare', password, hash }),
};

export const closePasswordWorkers = () => pool.close();
export const passwordPoolSize = POOL_SIZE;
