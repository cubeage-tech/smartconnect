import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app } from '../app';
import { INVITATION_TTL_MS } from '../lib/policy';
import { prisma } from '../lib/prisma';
import { createWorkspace, TestUser } from './collab-helpers';
import { authHeader, createAndLoginUser, grantTier } from './helpers';
import { collect, nextEvent, useSocketHarness } from './socket-harness';

/**
 * Workspace member discovery and invitations (Add people → Send invitations),
 * through the real API on a disposable local database: a manager browses or
 * searches registered accounts (public profile only, members and pending
 * invitations marked), invites several at once, and each invitee accepts or
 * declines in the app — joining exactly once, only that workspace, and only
 * after accepting. The inviter hears the answer live.
 */
const { connect } = useSocketHarness();

const as = (u: { token: string }) => ({
  get: (path: string) => request(app).get(path).set(authHeader(u.token)),
  post: (path: string, body?: object) => request(app).post(path).set(authHeader(u.token)).send(body ?? {}),
});
const tag = () => randomUUID().slice(0, 8);
const login = (loginId: string, password: string) => request(app).post('/api/auth/login').send({ email: loginId, password });

type Account = { id: string; username: string; loginId: string; token: string };
const provision = async (admin: TestUser, overrides: Record<string, unknown> = {}): Promise<Account> => {
  const t = tag();
  const body = { username: `disc_${t}`, loginId: `disc_${t}@example.test`, password: `pass-${t}-Aa1!`, ...overrides };
  const created = await as(admin).post('/api/admin/users', body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const session = await login(body.loginId as string, body.password as string);
  expect(session.status).toBe(200);
  return { id: created.body.id, username: body.username as string, loginId: body.loginId as string, token: session.body.token };
};

/** A Team Lead with a fresh workspace (the creator is its owner and an ADMIN member). */
const leadWithWorkspace = async (admin: TestUser) => {
  const lead = await provision(admin);
  await grantTier(lead.id);
  const ws = await createWorkspace(lead as unknown as TestUser, `Launch ${tag()}`);
  return { lead, ...ws };
};
const candidates = (u: Account, workspaceId: string, q = '', cursor?: string) =>
  as(u).get(`/api/workspaces/${workspaceId}/member-candidates?q=${encodeURIComponent(q)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
const receivedFor = async (u: Account) =>
  (await as(u).get('/api/invitations/received')).body as { id: string; workspace: { id: string; name: string }; inviter: { id: string; username: string } }[];

describe('workspace member discovery (Add people)', () => {
  it('a manager browses registered accounts page by page: public profile only, the caller never listed', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const { lead, workspaceId } = await leadWithWorkspace(admin);
    // More than one page (20) of active registered accounts. They only need to exist (they
    // never sign in), so they are created directly, like createAndLoginUser does, sharing one
    // password hash: through the admin API each cost a bcrypt hash and a login (~0.6 s on the
    // single JS thread), ~13 s of this test's 15 s budget.
    const fillerPassword = await bcrypt.hash(`filler-${tag()}-Aa1!`, 12);
    await prisma.user.createMany({
      data: Array.from({ length: 22 }, () => {
        const t = tag();
        return { username: `disc_${t}`, email: `disc_${t}@example.test`, password: fillerPassword };
      }),
    });

    const first = await candidates(lead, workspaceId);
    expect(first.status).toBe(200);
    const users = first.body.users as Record<string, unknown>[];
    expect(users.length).toBeGreaterThan(0);
    expect(users.length).toBeLessThanOrEqual(20);
    // Nothing beyond the public profile and the two flags.
    for (const u of users) expect(Object.keys(u).sort()).toEqual(['avatarId', 'displayName', 'id', 'invitationPending', 'isMember', 'username']);
    expect(JSON.stringify(first.body)).not.toMatch(/@example\.test|@2003|password|token|"email"/i);
    expect(users.map((u) => u.id)).not.toContain(lead.id);
    expect((await candidates(lead, workspaceId, lead.username)).body.users).toEqual([]);

    // The next page continues after this one (username order, in the database's collation): no account twice.
    expect(first.body.nextCursor).toBe(users[users.length - 1].username);
    const next = await candidates(lead, workspaceId, '', first.body.nextCursor);
    expect(next.status).toBe(200);
    const firstIds = new Set(users.map((u) => u.id));
    for (const u of next.body.users as { id: string }[]) expect(firstIds.has(u.id)).toBe(false);
    expect(new Set((next.body.users as { id: string }[]).map((u) => u.id)).size).toBe(next.body.users.length);
  });

  it('searches by username, display name, or the exact login (never an e-mail substring), and marks members and pending invitations', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const { lead, workspaceId } = await leadWithWorkspace(admin);
    const t = tag();
    const free = await provision(admin, { username: `find_${t}_a`, displayName: `Ivy ${t}` });
    const invited = await provision(admin, { username: `find_${t}_b` });
    const joined = await provision(admin, { username: `find_${t}_c` });

    expect((await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userId: invited.id })).status).toBe(201);
    expect((await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userId: joined.id })).status).toBe(201);
    const toAccept = (await receivedFor(joined)).find((r) => r.workspace.id === workspaceId)!;
    expect((await as(joined).post(`/api/invitations/received/${toAccept.id}/accept`)).status).toBe(200);

    const found = (await candidates(lead, workspaceId, `find_${t}`)).body.users as { id: string; isMember: boolean; invitationPending: boolean }[];
    expect(found.map((u) => [u.id, u.isMember, u.invitationPending])).toEqual([
      [free.id, false, false],
      [invited.id, false, true],
      [joined.id, true, false],
    ]);
    expect((await candidates(lead, workspaceId, `Ivy ${t}`)).body.users.map((u: { id: string }) => u.id)).toEqual([free.id]);
    expect((await candidates(lead, workspaceId, free.loginId.toUpperCase())).body.users.map((u: { id: string }) => u.id)).toEqual([free.id]);
    expect((await candidates(lead, workspaceId, '@example.test')).body.users.map((u: { id: string }) => u.id)).not.toContain(free.id);
  });

  it('only managers may discover accounts: members, outsiders and the shared workspace are refused', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const { lead, workspaceId } = await leadWithWorkspace(admin);
    const member = await provision(admin);
    const outsider = await provision(admin);
    await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userId: member.id });
    await as(member).post(`/api/invitations/received/${(await receivedFor(member))[0].id}/accept`);

    expect((await candidates(member, workspaceId)).status).toBe(403);
    expect((await candidates(outsider, workspaceId)).status).toBe(403);
    expect((await candidates(outsider, workspaceId, member.username)).status).toBe(403);
    expect((await as(member).post(`/api/workspaces/${workspaceId}/members`, { userIds: [outsider.id] })).status).toBe(403);
    const shared = await prisma.workspace.findFirst({ where: { isDefault: true }, select: { id: true } });
    if (shared) expect((await candidates(lead, shared.id)).status).toBe(403);
  });

  it('offers only active accounts, and lists people without a profile, display name or photo (nulls, not an error)', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const { lead, workspaceId } = await leadWithWorkspace(admin);
    const t = tag();
    // Created directly, so none of them has a UserProfile row at all; two are not active.
    await prisma.user.createMany({
      data: (['bare', 'suspended', 'banned'] as const).map((kind) => ({
        username: `opt_${t}_${kind}`,
        email: `opt_${t}_${kind}@example.test`,
        password: 'never-signs-in',
        status: kind === 'suspended' ? ('SUSPENDED' as const) : kind === 'banned' ? ('BANNED' as const) : ('ACTIVE' as const),
      })),
    });
    // A profile with a display name and no photo.
    const named = await provision(admin, { username: `opt_${t}_named`, displayName: `Named ${t}` });

    const res = await candidates(lead, workspaceId, `opt_${t}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.users).toEqual([
      { id: expect.any(String), username: `opt_${t}_bare`, displayName: null, avatarId: null, isMember: false, invitationPending: false },
      { id: named.id, username: `opt_${t}_named`, displayName: `Named ${t}`, avatarId: null, isMember: false, invitationPending: false },
    ]);
    // Inactive accounts are never offered, not even by their exact username or login.
    for (const kind of ['suspended', 'banned']) {
      expect((await candidates(lead, workspaceId, `opt_${t}_${kind}`)).body.users).toEqual([]);
      expect((await candidates(lead, workspaceId, `opt_${t}_${kind}@example.test`)).body.users).toEqual([]);
    }
  });

  it("marks only this workspace's members and live invitations; another workspace's state never shows, and its manager is refused", async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const a = await leadWithWorkspace(admin);
    const b = await leadWithWorkspace(admin);
    const t = tag();
    const member = await provision(admin, { username: `iso_${t}_member` });
    const invited = await provision(admin, { username: `iso_${t}_pending` });
    const expired = await provision(admin, { username: `iso_${t}_expired` });

    // Workspace B: one joins, one stays invited.
    expect((await as(b.lead).post(`/api/workspaces/${b.workspaceId}/members`, { userIds: [member.id, invited.id] })).status).toBe(200);
    const toAccept = (await receivedFor(member)).find((r) => r.workspace.id === b.workspaceId)!;
    expect((await as(member).post(`/api/invitations/received/${toAccept.id}/accept`)).status).toBe(200);
    // Workspace A: an invitation older than its lifetime no longer counts as pending.
    expect((await as(a.lead).post(`/api/workspaces/${a.workspaceId}/members`, { userId: expired.id })).status).toBe(201);
    await prisma.invitation.updateMany({
      where: { workspaceId: a.workspaceId, email: expired.loginId },
      data: { createdAt: new Date(Date.now() - INVITATION_TTL_MS - 60_000) },
    });

    const flags = (res: request.Response) =>
      (res.body.users as { username: string; isMember: boolean; invitationPending: boolean }[]).map((u) => [u.username, u.isMember, u.invitationPending]);
    const inA = await candidates(a.lead, a.workspaceId, `iso_${t}`);
    expect(flags(inA)).toEqual([
      [`iso_${t}_expired`, false, false],
      [`iso_${t}_member`, false, false],
      [`iso_${t}_pending`, false, false],
    ]);
    expect(JSON.stringify(inA.body)).not.toContain(b.workspaceId);
    expect(flags(await candidates(b.lead, b.workspaceId, `iso_${t}`))).toEqual([
      [`iso_${t}_expired`, false, false],
      [`iso_${t}_member`, true, false],
      [`iso_${t}_pending`, false, true],
    ]);
    // Managing one workspace gives no view of another's.
    expect((await candidates(a.lead, b.workspaceId)).status).toBe(403);
    expect((await candidates(b.lead, a.workspaceId, `iso_${t}`)).status).toBe(403);
  });
});

describe('sending invitations (one or several)', () => {
  it('invites several accounts at once with an outcome for each — never a direct add — and nothing is duplicated', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const { lead, workspaceId } = await leadWithWorkspace(admin);
    const [a, b, c] = [await provision(admin), await provision(admin), await provision(admin)];
    const suspended = await provision(admin);
    await prisma.user.update({ where: { id: suspended.id }, data: { status: 'SUSPENDED' } });
    // c is already pending; a is invited twice in the same request.
    expect((await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userId: c.id })).status).toBe(201);

    const res = await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userIds: [a.id, b.id, a.id, c.id, suspended.id, lead.id, randomUUID()] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const outcomes = Object.fromEntries((res.body.results as { userId: string; outcome: string }[]).map((r) => [r.userId, r.outcome]));
    expect(outcomes[a.id]).toBe('invited');
    expect(outcomes[b.id]).toBe('invited');
    expect(outcomes[c.id]).toBe('pending');
    expect(outcomes[suspended.id]).toBe('unavailable');
    expect(outcomes[lead.id]).toBe('self'); // nobody invites themselves
    expect(res.body.results).toHaveLength(6); // the repeated id once
    expect(res.body.summary).toEqual({ invited: 2, pending: 1, member: 0, failed: 3 });
    expect(JSON.stringify(res.body)).not.toMatch(/@example\.test|token|inviteLink/i);

    // One pending invitation per account, nobody joined yet.
    for (const u of [a, b, c]) {
      expect(await prisma.invitation.count({ where: { workspaceId, email: u.loginId, status: 'pending' } })).toBe(1);
      expect(await prisma.workspaceMember.count({ where: { workspaceId, userId: u.id } })).toBe(0);
    }
    expect(await prisma.invitation.count({ where: { workspaceId, email: suspended.loginId } })).toBe(0);

    // Bad requests.
    expect((await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userIds: [] })).status).toBe(400);
    expect((await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userIds: Array.from({ length: 51 }, () => randomUUID()) })).status).toBe(400);
  });

  it('a manager who is not a member (organization admin) cannot invite themselves', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const { lead, workspaceId } = await leadWithWorkspace(admin);
    await prisma.workspaceMember.deleteMany({ where: { workspaceId, userId: lead.id } }); // still the organization's owner
    const self = await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userId: lead.id });
    expect(self.status).toBe(400);
    const bulk = await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userIds: [lead.id] });
    expect(bulk.body.results[0]).toMatchObject({ userId: lead.id, outcome: 'self' });
  });
});

describe('the invitee answers in the app', () => {
  it('receives "<inviter> invited you to join <workspace>" live; accepting joins exactly that workspace once; the inviter and members hear it', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const { lead, workspaceId, generalChannelId } = await leadWithWorkspace(admin);
    const other = await createWorkspace(lead as unknown as TestUser, `Private ${tag()}`);
    const invitee = await provision(admin);
    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { name: true } });

    const inviteeTabA = await connect(invitee as unknown as TestUser);
    const inviteeTabB = await connect(invitee as unknown as TestUser);
    const leadConn = await connect(lead as unknown as TestUser);
    const arrives = nextEvent<{ workspaceId: string }>(inviteeTabA.socket, 'invitations:changed', (p) => p.workspaceId === workspaceId);
    expect((await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userIds: [invitee.id] })).body.summary.invited).toBe(1);
    await arrives;

    // What the notification shows: the workspace and who invited them.
    const [received] = await receivedFor(invitee);
    expect(received).toMatchObject({ workspace: { id: workspaceId, name: workspace.name }, inviter: { id: lead.id, username: lead.username } });
    expect(await prisma.workspaceMember.count({ where: { userId: invitee.id, workspaceId } })).toBe(0);

    // Someone else cannot accept or decline it.
    const stranger = await provision(admin);
    expect((await as(stranger).post(`/api/invitations/received/${received.id}/accept`)).status).toBe(404);
    expect((await as(stranger).post(`/api/invitations/received/${received.id}/decline`)).status).toBe(404);
    expect(await prisma.workspaceMember.count({ where: { userId: stranger.id, workspaceId } })).toBe(0);

    const otherTab = nextEvent<{ workspaceId: string; state: string }>(inviteeTabB.socket, 'invitations:changed', (p) => p.state === 'accepted');
    const answered = nextEvent<{ invitationId: string; workspaceId: string; workspaceName: string; state: string; invitee: { id: string } }>(leadConn.socket, 'invitation:responded');
    const memberJoined = nextEvent<{ workspaceId: string; userId: string }>(leadConn.socket, 'workspace:member_joined');
    const accepted = await as(invitee).post(`/api/invitations/received/${received.id}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ workspaceId, generalChannelId });
    expect(await otherTab).toMatchObject({ workspaceId, state: 'accepted' });
    expect(await answered).toMatchObject({ invitationId: received.id, workspaceId, workspaceName: workspace.name, state: 'accepted', invitee: { id: invitee.id } });
    expect(JSON.stringify(await memberJoined)).not.toContain(invitee.loginId);
    expect(await memberJoined).toEqual({ workspaceId, userId: invitee.id });

    // Exactly one membership, as a MEMBER; the invitation is used; a repeat accept changes nothing.
    expect(await prisma.workspaceMember.findMany({ where: { userId: invitee.id, workspaceId }, select: { role: true } })).toEqual([{ role: 'MEMBER' }]);
    expect((await prisma.invitation.findUniqueOrThrow({ where: { id: received.id } })).status).toBe('accepted');
    expect((await as(invitee).post(`/api/invitations/received/${received.id}/accept`)).status).toBe(200);
    expect(await prisma.workspaceMember.count({ where: { userId: invitee.id, workspaceId } })).toBe(1);
    expect(await receivedFor(invitee)).toEqual([]);

    // It is in their workspace list (a workspace they don't own: "Shared with me"), and only that one.
    const list = (await as(invitee).get('/api/workspaces')).body as { id: string; isOwner?: boolean }[];
    expect(list.find((w) => w.id === workspaceId)).toMatchObject({ id: workspaceId });
    expect(list.find((w) => w.id === workspaceId)?.isOwner).toBeFalsy();
    expect(list.map((w) => w.id)).not.toContain(other.workspaceId);
    // Data isolation: that workspace's channel opens, the lead's other private workspace does not.
    expect((await as(invitee).get(`/api/channels/${generalChannelId}/messages`)).status).toBe(200);
    expect((await as(invitee).get(`/api/channels/${other.generalChannelId}/messages`)).status).toBe(403);
  });

  it('declining creates no membership, closes the invitation, and tells the inviter', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const { lead, workspaceId } = await leadWithWorkspace(admin);
    const invitee = await provision(admin);
    await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userIds: [invitee.id] });
    const [received] = await receivedFor(invitee);
    const leadConn = await connect(lead as unknown as TestUser);
    const answered = nextEvent<{ state: string; invitee: { id: string } }>(leadConn.socket, 'invitation:responded');
    const joins = collect(leadConn.socket, 'workspace:member_joined', 800);

    expect((await as(invitee).post(`/api/invitations/received/${received.id}/decline`)).status).toBe(200);
    expect(await answered).toMatchObject({ state: 'declined', invitee: { id: invitee.id } });
    expect(await joins).toEqual([]);
    expect(await prisma.workspaceMember.count({ where: { userId: invitee.id, workspaceId } })).toBe(0);
    expect((await prisma.invitation.findUniqueOrThrow({ where: { id: received.id } })).status).toBe('declined');
    expect((await as(invitee).post(`/api/invitations/received/${received.id}/accept`)).status).toBe(400); // declined is final
    expect(await prisma.workspaceMember.count({ where: { userId: invitee.id, workspaceId } })).toBe(0);
    // They can be invited again afterwards (a new invitation).
    expect((await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userIds: [invitee.id] })).body.summary.invited).toBe(1);
  });

  it('two simultaneous accepts (a double tap, two tabs) create exactly one membership and both succeed', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const { lead, workspaceId } = await leadWithWorkspace(admin);
    const invitee = await provision(admin);
    await as(lead).post(`/api/workspaces/${workspaceId}/members`, { userIds: [invitee.id] });
    const [received] = await receivedFor(invitee);

    const results = await Promise.all(Array.from({ length: 5 }, () => as(invitee).post(`/api/invitations/received/${received.id}/accept`)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await prisma.workspaceMember.count({ where: { userId: invitee.id, workspaceId } })).toBe(1);
    const general = await prisma.channel.findFirstOrThrow({ where: { workspaceId, name: 'General', isDM: false }, select: { id: true } });
    expect(await prisma.channelMember.count({ where: { userId: invitee.id, channelId: general.id } })).toBe(1);
  });
});
