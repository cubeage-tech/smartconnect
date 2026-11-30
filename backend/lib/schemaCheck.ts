import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';

/**
 * Startup check: is the database this server talks to missing any of the
 * migrations in prisma/migrations?
 *
 * Production applies them before it starts (render.yaml: `npm run db:deploy
 * && …`), but `npm run dev` does not, so a local server can run code that
 * expects columns or tables its database does not have yet. Then only the
 * queries touching them fail, each with a generic 500 ("Something went wrong
 * on our side") — e.g. Add members → Existing users, which reads the profile
 * photo column, while the People list keeps working. This turns that silent,
 * partial breakage into one clear line in the server log at startup.
 *
 * Read-only: it lists migration folders and reads Prisma's own
 * `_prisma_migrations` table; it never applies, changes or creates anything.
 */

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');

export type SchemaStatus =
  | { state: 'current'; applied: number }
  | { state: 'behind'; pending: string[] }
  | { state: 'unknown'; reason: string };

/** Migration folders (named <timestamp>_<name>), oldest first. */
export const migrationNames = async (dir = MIGRATIONS_DIR) =>
  (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
    .map((entry) => entry.name)
    .sort();

export const checkSchema = async (prisma: Pick<PrismaClient, '$queryRawUnsafe'>, dir = MIGRATIONS_DIR): Promise<SchemaStatus> => {
  let expected: string[];
  try {
    expected = await migrationNames(dir);
  } catch (err) {
    return { state: 'unknown', reason: `cannot read ${dir}: ${(err as Error).message}` };
  }
  let applied: Set<string>;
  try {
    const rows = await prisma.$queryRawUnsafe<{ migration_name: string }[]>(
      'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL'
    );
    applied = new Set(rows.map((row) => row.migration_name));
  } catch (err) {
    return { state: 'unknown', reason: `cannot read _prisma_migrations: ${(err as Error).message.split('\n').pop()}` };
  }
  const pending = expected.filter((name) => !applied.has(name));
  return pending.length ? { state: 'behind', pending } : { state: 'current', applied: expected.length };
};

/** Logs the result; never throws and never stops the server. */
export const reportSchemaStatus = async (prisma: Pick<PrismaClient, '$queryRawUnsafe'>, log: Pick<Console, 'warn' | 'error'> = console) => {
  try {
    const status = await checkSchema(prisma);
    if (status.state === 'behind') {
      log.error(
        `DATABASE SCHEMA IS BEHIND THE CODE: ${status.pending.length} migration(s) not applied to this database: ${status.pending.join(', ')}. ` +
          'Features that use them will fail with 500 errors. Apply them with `npm run db:deploy` (prisma migrate deploy) against this database.'
      );
    } else if (status.state === 'unknown') {
      log.warn(`Could not check the database schema version (${status.reason}).`);
    }
    return status;
  } catch (err) {
    log.warn(`Could not check the database schema version (${(err as Error).message}).`);
    return { state: 'unknown', reason: (err as Error).message } as const;
  }
};
