import { randomUUID } from 'crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app } from '../app';
import { prisma } from '../lib/prisma';
import { createWorkspace, TestUser } from './collab-helpers';
import { authHeader, createAndLoginUser, grantTier } from './helpers';
import { nextEvent, useSocketHarness } from './socket-harness';

/**
 * Persistent workspace-invitation notifications (Activity → Invitations,
 * GET /api/invitations/received?all=1): each entry is the invitation itself,
 * so it survives reloads and new sessions, is only ever its recipient's, and
 * always shows the invitation's real state — actionable only while accepting
 * would succeed. Answers go through the existing accept/decline endpoints.
 */
const { connect } = useSocketHarness();

const as = (u: { token: string }) => ({
  get: (path: string) => request(app).get(path).set(authHeader(u.token)),
  post: (path: string, body?: object) => request(app).post(path).set(authHeader(u.token)).send(body ?? {}),
  del: (path: string) => request(app).delete(path).set(authHeader(u.token)),
});
const tag = () => randomUUID().slice(0, 8);
const login = (loginId: string, password: string) => request(app).post('/api/auth/login').send({ email: loginId, password });

type Account = { id: string; username: string; loginId: string; password: string; token: string };
const provision = async (admin: TestUser): Promise<Account> => {
  const t = tag();
  const body = { username: `note_${t}`, loginId: `note_${t}@example.test`, password: `pass-${t}-Aa1!` };
  const created = await as(admin).post('/api/admin/users', body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const session = await login(body.loginId, body.password);
  return { id: created.body.id, username: body.username, loginId: body.loginId, password: body.password, token: session.body.token };
};
const setup = async () => {
  const admin = await createAndLoginUser({ role: 'ADMIN' });
  const lead = await provision(admin);
  await grantTier(lead.id);
  const ws = await createWorkspace(lead as unknown as TestUser, `Launch ${tag()}`);
  const invitee = await provision(admin);
  const name = (await prisma.workspace.findUniqueOrThrow({ where: { id: ws.workspaceId }, select: { name: true } })).name;
  return { admin, lead, invitee, name, ...ws };
};
type Entry = { id: string; type: string; workspace: { id: string; name: string }; inviter: { id: string; username: string }; state: string; actionable: boolean; isMember: boolean };
const notifications = async (u: Account) => {
  const res = await as(u).get('/api/invitations/received?all=1');
  expect(res.status).toBe(200);
  return res.body as Entry[];
};
const invite = async (lead: Account, workspaceId: string, invitee: Account) =>
  (await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userIds: [invitee.id] })).body;

describe('workspace invitation notifications', () => {
  it('an invitation creates a persistent entry for its recipient only — still there after signing in again; no token or login in it', async () => {
    const { admin, lead, invitee, name, workspaceId } = await setup();
    expect(await notifications(invitee)).toEqual([]);
    await invite(lead, workspaceId, invitee);

    const [entry, ...rest] = await notifications(invitee);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ type: 'workspace_invitation', workspace: { id: workspaceId, name }, inviter: { id: lead.id, username: lead.username }, state: 'pending', actionable: true, isMember: false });
    expect(JSON.stringify(entry)).not.toMatch(/token|@example\.test|password/i);

    // A new session (log out, log in): the same entry.
    const again = await login(invitee.loginId, invitee.password);
    expect((await notifications({ ...invitee, token: again.body.token })).map((e) => e.id)).toEqual([entry.id]);
    // Nobody else sees it — not the inviter, not another account.
    expect((await notifications(lead)).map((e) => e.id)).not.toContain(entry.id);
    expect((await notifications(await provision(admin))).map((e) => e.id)).not.toContain(entry.id);
  });

  it('accepting through the existing endpoint: one membership (even when repeated), and the entry shows accepted with nothing left to answer', async () => {
    const { lead, invitee, workspaceId } = await setup();
    await invite(lead, workspaceId, invitee);
    const [entry] = await notifications(invitee);
    const results = await Promise.all([1, 2, 3].map(() => as(invitee).post(`/api/invitations/received/${entry.id}/accept`)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await prisma.workspaceMember.count({ where: { userId: invitee.id, workspaceId } })).toBe(1);
    expect(await notifications(invitee)).toEqual([expect.objectContaining({ id: entry.id, state: 'accepted', actionable: false, isMember: true })]);
  });

  it('declining: no membership; the entry shows declined; a new invitation later is a new entry', async () => {
    const { lead, invitee, workspaceId } = await setup();
    await invite(lead, workspaceId, invitee);
    const [entry] = await notifications(invitee);
    expect((await as(invitee).post(`/api/invitations/received/${entry.id}/decline`)).status).toBe(200);
    expect(await prisma.workspaceMember.count({ where: { userId: invitee.id, workspaceId } })).toBe(0);
    expect(await notifications(invitee)).toEqual([expect.objectContaining({ id: entry.id, state: 'declined', actionable: false })]);
    expect((await as(invitee).post(`/api/invitations/received/${entry.id}/accept`)).status).toBe(400);

    await invite(lead, workspaceId, invitee);
    const list = await notifications(invitee);
    expect(list.map((e) => e.state)).toEqual(['pending', 'declined']); // newest first
    expect(list[0].id).not.toBe(entry.id);
  });

  it('a revoked invitation is no longer actionable and cannot be accepted; open sessions are told', async () => {
    const { lead, invitee, workspaceId } = await setup();
    await invite(lead, workspaceId, invitee);
    const [entry] = await notifications(invitee);
    const conn = await connect(invitee as unknown as TestUser);
    const told = nextEvent<{ workspaceId: string }>(conn.socket, 'invitations:changed', (p) => p.workspaceId === workspaceId);
    expect((await as(lead).del(`/api/workspaces/${workspaceId}/invitations/${entry.id}`)).status).toBe(200);
    await told;
    expect(await notifications(invitee)).toEqual([expect.objectContaining({ id: entry.id, state: 'revoked', actionable: false })]);
    expect((await as(invitee).post(`/api/invitations/received/${entry.id}/accept`)).status).toBe(400);
    expect(await prisma.workspaceMember.count({ where: { userId: invitee.id, workspaceId } })).toBe(0);
  });

  it('an expired invitation is no longer actionable; one whose inviter lost access is unavailable', async () => {
    const { lead, invitee, workspaceId } = await setup();
    await invite(lead, workspaceId, invitee);
    const [entry] = await notifications(invitee);
    // Expiry is simulated by moving the invitation 15 days back. An invitation to an existing
    // account is always sent after the account was created, so the account is moved back too
    // (an invitation from before an account existed is answered only through its link —
    // docs/SECURITY_TEMPORARY_UNVERIFIED_SIGNUP.md).
    await prisma.user.update({ where: { id: invitee.id }, data: { createdAt: new Date(Date.now() - 30 * 24 * 3600_000) } });
    await prisma.invitation.update({ where: { id: entry.id }, data: { createdAt: new Date(Date.now() - 15 * 24 * 3600_000) } });
    expect(await notifications(invitee)).toEqual([expect.objectContaining({ id: entry.id, state: 'expired', actionable: false })]);
    expect((await as(invitee).post(`/api/invitations/received/${entry.id}/accept`)).status).toBe(400);

    // A fresh invitation, then the inviter is no longer a manager of the workspace (removed from it and its organization).
    await invite(lead, workspaceId, invitee);
    const [fresh] = await notifications(invitee);
    expect(fresh).toMatchObject({ state: 'pending', actionable: true });
    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { organizationId: true } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { ownerId: invitee.id } });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId, userId: lead.id } });
    if (workspace.organizationId) await prisma.organizationMember.deleteMany({ where: { organizationId: workspace.organizationId, userId: lead.id } });
    expect((await notifications(invitee)).find((e) => e.id === fresh.id)).toMatchObject({ state: 'unavailable', actionable: false });
  });

  it('processing the same invitation again never creates a second entry', async () => {
    const { lead, invitee, workspaceId } = await setup();
    await invite(lead, workspaceId, invitee);
    await invite(lead, workspaceId, invitee);
    expect((await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userId: invitee.id })).status).toBe(200); // already pending
    expect(await notifications(invitee)).toHaveLength(1);
  });

  it('the pending list the rail uses is unchanged: pending, answerable invitations only', async () => {
    const { lead, invitee, workspaceId } = await setup();
    await invite(lead, workspaceId, invitee);
    const [entry] = await notifications(invitee);
    const pending = (await as(invitee).get('/api/invitations/received')).body as { id: string; state?: string }[];
    expect(pending.map((p) => p.id)).toEqual([entry.id]);
    expect(pending[0].state).toBeUndefined();
    await as(invitee).post(`/api/invitations/received/${entry.id}/decline`);
    expect((await as(invitee).get('/api/invitations/received')).body).toEqual([]);
  });
});
