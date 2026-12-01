import { randomUUID } from 'crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { prisma } from '../lib/prisma';
import { ensureSharedWorkspace } from '../lib/sharedWorkspace';
import { createWorkspace, TestUser } from './collab-helpers';
import { authHeader, createAndLoginUser, createTeamLead } from './helpers';

/**
 * SECURITY EXCEPTION — temporary unverified sign-up (acknowledged P1,
 * docs/SECURITY_TEMPORARY_UNVERIFIED_SIGNUP.md). Sign-up does not prove the
 * person owns the address. These tests pin the safeguards that hold while it
 * lasts — they do NOT make the risk go away:
 *
 *  - Someone who registers an invited address AFTER the invitation went out
 *    can't see, accept or decline it in the app; only the link (proof of
 *    possession) or signing up through it works.
 *  - Accounts that existed when they were invited keep answering in the app.
 *  - The audit trail tells unverified and verified identity claims apart,
 *    without storing the address.
 */
vi.mock('../utils/mailer', () => ({
  sendOtpEmail: vi.fn().mockResolvedValue(undefined),
  sendResetPasswordEmail: vi.fn().mockResolvedValue(undefined),
  sendInviteEmail: vi.fn().mockResolvedValue(undefined),
}));
import { sendOtpEmail } from '../utils/mailer';

const tag = () => randomUUID().slice(0, 8);
const as = (u: { token: string }) => ({
  get: (p: string) => request(app).get(p).set(authHeader(u.token)),
  post: (p: string, b: object = {}) => request(app).post(p).set(authHeader(u.token)).send(b),
});
const tokenOf = (inviteLink: string) => new URL(inviteLink).pathname.split('/').pop()!;
const invite = (lead: TestUser, workspaceId: string, email: string) => as(lead).post(`/api/workspaces/${workspaceId}/invites`, { email });
/** The public, unverified sign-up — with no invitation link. */
const directSignup = async (email: string, extra: object = {}) => {
  const res = await request(app).post('/api/auth/signup').send({ username: `u_${tag()}`, email, password: 'Some-password-123!', ...extra });
  expect(res.status).toBe(201);
  return { token: res.body.token as string, user: res.body.user as { id: string } };
};
const isMember = async (userId: string, workspaceId: string) =>
  !!(await prisma.workspaceMember.findUnique({ where: { userId_workspaceId: { userId, workspaceId } } }));

beforeAll(async () => {
  await ensureSharedWorkspace();
});

const invited = async () => {
  const lead = await createTeamLead();
  const { workspaceId } = await createWorkspace(lead, `Team ${tag()}`);
  const email = `invitee_${tag()}@example.test`;
  const created = await invite(lead, workspaceId, email);
  expect(created.status).toBe(201);
  expect(created.body.existingAccount).toBe(false);
  return { lead, workspaceId, email, invitationId: created.body.id as string, token: tokenOf(created.body.inviteLink) };
};

describe('an invited address registered by someone else AFTER the invitation went out', () => {
  it('cannot see, accept or decline that invitation in the app (no access from an unverified e-mail match)', async () => {
    const { workspaceId, email, invitationId } = await invited();
    // Someone who does not have the invitation registers that address directly.
    const squatter = await directSignup(email);

    expect((await as(squatter).get('/api/invitations/received')).body).toEqual([]);
    expect((await as(squatter).get('/api/invitations/received?all=1')).body).toEqual([]);
    expect((await as(squatter).post(`/api/invitations/received/${invitationId}/accept`)).status).toBe(404);
    expect((await as(squatter).post(`/api/invitations/received/${invitationId}/decline`)).status).toBe(404);
    expect(await isMember(squatter.user.id, workspaceId)).toBe(false);
    // …and the invitation is untouched, still waiting for its real recipient.
    expect((await prisma.invitation.findUnique({ where: { id: invitationId } }))?.status).toBe('pending');
  });

  it('can still accept with the invitation link (the link proves it reached them)', async () => {
    const { workspaceId, email, token } = await invited();
    const person = await directSignup(email);
    const accepted = await as(person).post(`/api/invitations/accept/${token}`);
    expect(accepted.status).toBe(200);
    expect(await isMember(person.user.id, workspaceId)).toBe(true);
  });

  it('signing up through the invitation link joins at once, as before', async () => {
    const { workspaceId, email, token } = await invited();
    const person = await directSignup(email, { inviteToken: token });
    expect(await isMember(person.user.id, workspaceId)).toBe(true);
  });
});

describe('accounts that already existed when they were invited', () => {
  it('still see and accept the invitation in the app (unchanged)', async () => {
    const lead = await createTeamLead();
    const { workspaceId } = await createWorkspace(lead, `Team ${tag()}`);
    const existing = await createAndLoginUser();
    const created = await invite(lead, workspaceId, existing.user.email);
    expect(created.body.existingAccount).toBe(true);
    const received = (await as(existing).get('/api/invitations/received')).body as { id: string }[];
    expect(received.map((r) => r.id)).toEqual([created.body.id]);
    expect((await as(existing).post(`/api/invitations/received/${created.body.id}/accept`)).status).toBe(200);
    expect(await isMember(existing.user.id, workspaceId)).toBe(true);
  });
});

describe('identity claims in the audit trail', () => {
  const auditOf = (userId: string) => prisma.auditLog.findMany({ where: { actorId: userId }, select: { action: true, details: true, targetType: true } });

  it('a direct sign-up is recorded as an UNVERIFIED e-mail claim — without the address', async () => {
    const email = `direct_${tag()}@example.test`;
    const { user } = await directSignup(email);
    const rows = await auditOf(user.id);
    expect(rows).toEqual([expect.objectContaining({ action: 'SIGNUP_UNVERIFIED_EMAIL', targetType: 'USER' })]);
    expect(rows[0].details).toMatch(/NOT verified/);
    expect(JSON.stringify(rows)).not.toContain(email);
  });

  it('a sign-up with an e-mailed code is recorded as VERIFIED', async () => {
    const email = `coded_${tag()}@example.test`;
    vi.mocked(sendOtpEmail).mockClear();
    expect((await request(app).post('/api/auth/signup-request').send({ username: `c_${tag()}`, email, password: 'Some-password-123!' })).status).toBe(200);
    const code = vi.mocked(sendOtpEmail).mock.calls[0][1];
    const verified = await request(app).post('/api/auth/verify-otp').send({ email, code });
    expect(verified.status).toBe(201);
    const rows = await auditOf(verified.body.user.id);
    expect(rows.map((r) => r.action)).toEqual(['SIGNUP_VERIFIED_EMAIL']);
    expect(JSON.stringify(rows)).not.toContain(email);
  });

  it('accepting records how: through the link, or in the app on an e-mail match', async () => {
    const { workspaceId, email, token } = await invited();
    const viaLink = await directSignup(email);
    await as(viaLink).post(`/api/invitations/accept/${token}`);
    const linkRows = await prisma.auditLog.findMany({ where: { actorId: viaLink.user.id, action: 'ACCEPT_INVITATION', targetId: workspaceId } });
    expect(linkRows.map((r) => r.details)).toEqual([expect.stringMatching(/through its invitation link/)]);

    const lead = await createTeamLead();
    const { workspaceId: other } = await createWorkspace(lead, `Team ${tag()}`);
    const existing = await createAndLoginUser();
    const created = await invite(lead, other, existing.user.email);
    await as(existing).post(`/api/invitations/received/${created.body.id}/accept`);
    const appRows = await prisma.auditLog.findMany({ where: { actorId: existing.user.id, action: 'ACCEPT_INVITATION', targetId: other } });
    expect(appRows.map((r) => r.details)).toEqual([expect.stringMatching(/in the app/)]);
    expect(JSON.stringify([...linkRows, ...appRows])).not.toContain(email);
  });
});
