/**
 * Launch-readiness load test — prepares an ISOLATED LOCAL database that
 * loadtest/seed.ts has already seeded, for loadtest/launch.k6.js:
 *
 *  - gives every seeded account the same real password (one bcrypt hash), so
 *    password sign-in is measured with the real cost (the seed disables
 *    passwords: its scenario uses pre-issued sessions);
 *  - turns LEADS of them into Team Leads who each create a workspace through
 *    the application's own service (as "Create a workspace" does), so the
 *    test can browse people and invite them like a real Team Lead;
 *  - writes <out.json>: the password, each lead's session and workspace, and
 *    every seeded account (id + login) as invitation targets.
 *
 *   DATABASE_URL=postgresql://user@localhost:PORT/<…load…> JWT_SECRET=… \
 *     npx tsx loadtest/prepare-launch.ts <leads> <out.json>
 *
 * Refuses anything that is not localhost or whose database name does not
 * contain "load". The password is a throwaway for that database only.
 */
import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { writeFileSync } from 'fs';
import { prisma } from '../lib/prisma';
import { issueSession } from '../lib/sessions';
import { createWorkspace } from '../modules/workspaces/workspaces.service';

const url = new URL(process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.pathname.includes('load')) {
  console.error('Refusing: DATABASE_URL must be a localhost database whose name contains "load".');
  process.exit(1);
}

const LEADS = Number(process.argv[2] ?? 30);
const OUT = process.argv[3];
const PASSWORD = 'Load-Test-Pass-1!';
if (!OUT || !Number.isInteger(LEADS) || LEADS < 1) {
  console.error('usage: tsx loadtest/prepare-launch.ts <leads> <out.json>');
  process.exit(1);
}

const main = async () => {
  const run = randomUUID().slice(0, 6);
  const users = await prisma.user.findMany({
    where: { email: { startsWith: 'load-' }, status: 'ACTIVE' },
    select: { id: true, email: true, username: true, role: true },
    orderBy: { username: 'asc' },
  });
  if (users.length < LEADS * 2) throw new Error(`only ${users.length} seeded accounts; run loadtest/seed.ts first`);

  const hash = await bcrypt.hash(PASSWORD, 12);
  const updated = await prisma.user.updateMany({ where: { email: { startsWith: 'load-' } }, data: { password: hash } });

  const step = Math.floor(users.length / LEADS);
  const leads: { userId: string; token: string; workspaceId: string }[] = [];
  for (let k = 0; k < LEADS; k++) {
    const lead = users[k * step];
    await prisma.accountTierGrant.upsert({ where: { userId: lead.id }, create: { userId: lead.id, tier: 'TEAM_LEAD' }, update: { tier: 'TEAM_LEAD' } });
    const { workspace } = await createWorkspace(lead.id, `Launch ${run} ${k}`);
    leads.push({ userId: lead.id, token: await issueSession(lead, { userAgent: 'k6-launch' }), workspaceId: workspace.id });
  }

  writeFileSync(OUT, JSON.stringify({ password: PASSWORD, leads, users: users.map((u) => ({ id: u.id, email: u.email })) }));
  console.log(`password set on ${updated.count} accounts; ${leads.length} Team Leads with a workspace each; written to ${OUT}`);
};

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
