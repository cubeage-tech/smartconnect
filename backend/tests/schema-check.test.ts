import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '../lib/prisma';
import { checkSchema, migrationNames, reportSchemaStatus } from '../lib/schemaCheck';

/**
 * lib/schemaCheck: a server whose database is missing migrations says so at
 * startup (a local `npm run dev` never applies them; production does before
 * it starts). Read-only: it lists the migration folders and reads
 * _prisma_migrations.
 */
describe('database schema check', () => {
  let dir: string;
  beforeAll(async () => {
    // A copy of the real migration list plus one this database has never seen.
    dir = await mkdtemp(join(tmpdir(), 'schema-check-'));
    for (const name of await migrationNames()) await mkdir(join(dir, name));
    await mkdir(join(dir, '29991231235959_not_applied_yet'));
    await writeFile(join(dir, 'migration_lock.toml'), 'provider = "postgresql"\n');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('reports a fully migrated database as current', async () => {
    const status = await checkSchema(prisma);
    expect(status).toEqual({ state: 'current', applied: (await migrationNames()).length });
  });

  it('names the migrations a database is missing, and the log line says how to apply them', async () => {
    expect(await checkSchema(prisma, dir)).toEqual({ state: 'behind', pending: ['29991231235959_not_applied_yet'] });

    const log = { warn: vi.fn(), error: vi.fn() };
    const fake = { $queryRawUnsafe: vi.fn().mockResolvedValue([{ migration_name: '20200101000000_old' }]) };
    const status = await reportSchemaStatus(fake as never, log);
    expect(status.state).toBe('behind');
    expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/DATABASE SCHEMA IS BEHIND THE CODE: \d+ migration\(s\) not applied.*npm run db:deploy/));
  });

  it('never throws: an unreadable migrations table is a warning', async () => {
    const log = { warn: vi.fn(), error: vi.fn() };
    const broken = { $queryRawUnsafe: vi.fn().mockRejectedValue(new Error('relation "_prisma_migrations" does not exist')) };
    await expect(reportSchemaStatus(broken as never, log)).resolves.toMatchObject({ state: 'unknown' });
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Could not check the database schema version'));
    expect(log.error).not.toHaveBeenCalled();
  });

  it('only reads: one SELECT on _prisma_migrations', async () => {
    const spy = { $queryRawUnsafe: vi.fn().mockResolvedValue([]) };
    await checkSchema(spy as never);
    expect(spy.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    expect(spy.$queryRawUnsafe.mock.calls[0][0]).toMatch(/^SELECT migration_name FROM "_prisma_migrations"/);
  });
});
