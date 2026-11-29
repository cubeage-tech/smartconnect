import { RESERVED_LOGINS } from '../../lib/systemAccounts';
import { logAuditEvent } from '../../lib/auditLog';
import { userIdsByEmail } from '../../lib/identity';
import { isUuid } from '../../lib/messageInput';
import { prisma } from '../../lib/prisma';
import { ChannelAccess } from '../../sockets/channelAccess';
import { getPresenceInWorkspace, getPresenceMapInWorkspace } from '../../sockets/presence.handlers';
import {
  assertCanHoldElevatedRole,
  assertWorkspace,
  canChangeWorkspaceRole,
  canJoinWorkspaces,
  canSeeWorkspaceMemberEmails,
  canRemoveWorkspaceMember,
  DirectoryViewer,
  invitationState,
  isGeneralChannelName,
  loadHierarchyActor,
  loadWorkspaceActor,
  normalizeEmail,
  projectChannelAccessWhere,
  visibleEmail,
} from '../../lib/policy';
import { SYSTEM_USER_EMAIL } from '../../lib/sharedWorkspace';
import { createInvitationForAddress } from '../invitations/invitations.service';
import { Prisma } from '@prisma/client';
import { emitToWorkspace } from '../../sockets/registry';
import { assertCanLeaveChannel } from '../channels/channelManagement.service';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Workspace People directory, profiles, and membership removal (Batch 2).
 * Callers are already verified as workspace members by requireWorkspaceAccess
 * (or channel members by requireChannelMembership).
 */

const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;

const isGeneralChannel = (channel: { name: string | null; isDM: boolean }) =>
  !channel.isDM && isGeneralChannelName(channel.name);

// P1-D (FA-SEC-03): e-mails, and searching by e-mail, only for viewers who may
// see them (lib/policy canSeeWorkspaceMemberEmails) — everyone sees their own.
export const listMembers = async (
  viewer: DirectoryViewer,
  workspaceId: string,
  query: { q?: unknown; cursor?: unknown; limit?: unknown }
) => {
  const take = Math.min(Math.max(Number(query.limit) || PAGE_DEFAULT, 1), PAGE_MAX);
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '';
  const cursor = isUuid(query.cursor) ? query.cursor : undefined;

  const [workspace, rows] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { ownerId: true } }),
    prisma.workspaceMember.findMany({
      where: {
        workspaceId,
        ...(q
          ? {
              user: {
                OR: [
                  { username: { contains: q, mode: 'insensitive' as const } },
                  { profile: { displayName: { contains: q, mode: 'insensitive' as const } } },
                  ...(viewer.canSeeEmails ? [{ email: { contains: q, mode: 'insensitive' as const } }] : []),
                ],
              },
            }
          : {}),
      },
      select: {
        id: true,
        role: true,
        createdAt: true,
        user: { select: { id: true, username: true, email: true, profile: { select: { title: true, displayName: true } } } },
      },
      orderBy: [{ user: { username: 'asc' } }, { id: 'asc' }],
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    }),
  ]);

  const page = rows.slice(0, take);
  const presence = await getPresenceMapInWorkspace(page.map((m) => m.user.id), workspaceId);
  return {
    members: page.map((m) => ({
      id: m.user.id,
      username: m.user.username,
      email: visibleEmail(viewer, m.user),
      displayName: m.user.profile?.displayName ?? null,
      title: m.user.profile?.title ?? null,
      role: m.role,
      isOwner: workspace?.ownerId === m.user.id,
      joinedAt: m.createdAt,
      presence: presence.get(m.user.id) ?? null,
    })),
    nextCursor: rows.length > take ? page[page.length - 1].id : null,
  };
};

export const getMemberProfile = async (viewer: DirectoryViewer, workspaceId: string, userId: string) => {
  if (!isUuid(userId)) throw new HttpError(400, 'Invalid user id.');
  const membership = await prisma.workspaceMember.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    select: {
      role: true,
      createdAt: true,
      workspace: { select: { ownerId: true } },
      // Exactly the profile fields returned below (like listMembers). Loading
      // the whole row tied every profile card to every UserProfile column: a
      // database still missing one (e.g. a pending migration) failed every
      // profile with a 500 while the directory list kept working.
      user: {
        select: {
          id: true,
          username: true,
          email: true,
          profile: { select: { displayName: true, title: true, bio: true, timezone: true } },
        },
      },
    },
  });
  if (!membership) throw new HttpError(404, 'This person is not a member of this workspace.');

  const sharedChannels = await prisma.channel.findMany({
    where: {
      workspaceId,
      isDM: false,
      AND: [{ members: { some: { userId } } }, { members: { some: { userId: viewer.id } } }],
      // Batch 3/C: never list a private project's channel to a non-member viewer.
      ...projectChannelAccessWhere(viewer.id),
    },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
    take: 20,
  });

  const profile = membership.user.profile;
  return {
    id: membership.user.id,
    username: membership.user.username,
    email: visibleEmail(viewer, membership.user),
    role: membership.role,
    isOwner: membership.workspace.ownerId === userId,
    joinedAt: membership.createdAt,
    displayName: profile?.displayName ?? null,
    title: profile?.title ?? null,
    bio: profile?.bio ?? null,
    timezone: profile?.timezone ?? null,
    presence: await getPresenceInWorkspace(userId, workspaceId),
    sharedChannels,
  };
};

// ---- Adding registered accounts (P2) ----------------------------------------
// A workspace manager (lib/policy 'workspace.manageInvitations': workspace
// OWNER/ADMIN or organization OWNER/ADMIN; never the shared workspace) finds
// existing registered accounts and invites them. Nobody joins behind their
// back: they accept (or decline) the invitation in the app, like every other
// existing-account invitation (invitations.service).


const CANDIDATE_PAGE = 20;

/**
 * GET /api/workspaces/:workspaceId/member-candidates?q=&cursor= — the "Add
 * people" list: active registered accounts, 20 at a time in username order.
 * With no query it lists them (browse); with one it matches the username or
 * display name, or the exact login (never an e-mail substring — FA-SEC-03).
 * Each entry says whether the account is already a member and whether an
 * invitation to this workspace is pending, so the manager sees it before
 * choosing. The caller never appears (nobody invites themselves). Only the
 * public profile goes out: id, username, display name and photo id — never
 * the login, which is read here only to match pending invitations.
 */
export const searchMemberCandidates = async (actorId: string, workspaceId: string, query: { q?: unknown; cursor?: unknown }) => {
  assertWorkspace(await loadWorkspaceActor(actorId, workspaceId), 'workspace.manageInvitations');
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '';
  const cursor = typeof query.cursor === 'string' && query.cursor.length <= 200 ? query.cursor : null;
  const where: Prisma.UserWhereInput = {
    status: 'ACTIVE',
    email: { notIn: RESERVED_LOGINS },
    id: { not: actorId },
    ...(cursor ? { username: { gt: cursor } } : {}),
  };
  if (q) {
    // Stage 6C (IDN-3): the exact login, in any letter case — never a pattern ("_", "%", "\" are ordinary characters).
    const exactLogin = await userIdsByEmail(prisma, q);
    where.OR = [
      { username: { contains: q, mode: 'insensitive' } },
      { profile: { displayName: { contains: q, mode: 'insensitive' } } },
      // An exact login only — never an e-mail substring search (FA-SEC-03).
      { id: { in: exactLogin } },
    ];
  }
  const rows = await prisma.user.findMany({
    where,
    select: {
      id: true,
      username: true,
      email: true,
      profile: { select: { displayName: true, avatarAttachmentId: true } },
      workspaces: { where: { workspaceId }, select: { id: true } },
    },
    orderBy: { username: 'asc' },
    take: CANDIDATE_PAGE + 1,
  });
  const page = rows.slice(0, CANDIDATE_PAGE);
  const pending = await pendingInvitationAddresses(workspaceId);
  return {
    users: page.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.profile?.displayName ?? null,
      avatarId: u.profile?.avatarAttachmentId ?? null,
      isMember: u.workspaces.length > 0,
      invitationPending: u.workspaces.length === 0 && pending.has(normalizeEmail(u.email)),
    })),
    nextCursor: rows.length > CANDIDATE_PAGE ? page[page.length - 1].username : null,
  };
};

/** Logins with a live (pending, unexpired) invitation to the workspace — for matching only, never returned. */
const pendingInvitationAddresses = async (workspaceId: string) => {
  const rows = await prisma.invitation.findMany({ where: { workspaceId, status: 'pending' }, select: { email: true, status: true, createdAt: true } });
  return new Set(rows.filter((row) => invitationState(row) === 'pending').map((row) => normalizeEmail(row.email)));
};

/**
 * POST /api/workspaces/:workspaceId/members { userId } — Settings → Members →
 * Add people. Creates the same workspace invitation as People → Add members
 * (invitations.service createInvitationForAddress): in the app at once, and
 * by e-mail when the account's login is an address and a provider is set up.
 * The account joins (MEMBER + General) only when it accepts. Its login and
 * the invitation link are never returned to the manager (FA-SEC-03).
 */
export const addWorkspaceMember = async (actorId: string, workspaceId: string, userId: unknown) => {
  const actor = await loadWorkspaceActor(actorId, workspaceId);
  assertWorkspace(actor, 'workspace.manageInvitations');
  if (!isUuid(userId)) throw new HttpError(400, 'Choose a registered user to add.');
  if (userId === actorId) throw new HttpError(400, "You can't invite yourself.");
  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, username: true, email: true, status: true, profile: { select: { displayName: true } } },
  });
  if (!target || RESERVED_LOGINS.includes(target.email)) throw new HttpError(404, 'User not found.');
  if (!canJoinWorkspaces(target)) throw new HttpError(409, 'That account is not active and cannot join this workspace.');
  if (await prisma.workspaceMember.findUnique({ where: { userId_workspaceId: { userId: target.id, workspaceId } }, select: { id: true } })) {
    throw new HttpError(409, `${target.username} is already a member of this workspace.`);
  }

  const { status, body } = await createInvitationForAddress(normalizeEmail(target.email), actorId, workspaceId);
  return {
    status,
    body: {
      invited: true as const,
      invitationId: body.id,
      duplicate: (body as { duplicate?: boolean }).duplicate === true,
      emailSent: body.emailSent,
      user: { id: target.id, username: target.username, displayName: target.profile?.displayName ?? null },
    },
  };
};

export type InviteOutcome = 'invited' | 'pending' | 'member' | 'unavailable' | 'not_found' | 'self' | 'failed';
const MAX_BULK_INVITES = 50;

/**
 * POST /api/workspaces/:workspaceId/members { userIds: [...] } — "Send
 * invitations" for several selected accounts at once. The same invitation as
 * the single form above (one per account, never a direct add), each on its
 * own: one failing never stops the others, and every account gets its own
 * outcome — invited, already pending, already a member, or why not.
 */
export const inviteWorkspaceMembers = async (actorId: string, workspaceId: string, userIds: unknown) => {
  assertWorkspace(await loadWorkspaceActor(actorId, workspaceId), 'workspace.manageInvitations');
  if (!Array.isArray(userIds) || userIds.length === 0) throw new HttpError(400, 'Choose at least one person to invite.');
  if (userIds.length > MAX_BULK_INVITES) throw new HttpError(400, `Invite at most ${MAX_BULK_INVITES} people at a time.`);
  const ids = [...new Set(userIds)];
  const results: { userId: string; outcome: InviteOutcome; message?: string; user?: { id: string; username: string; displayName: string | null } }[] = [];
  for (const userId of ids) {
    if (typeof userId !== 'string' || !isUuid(userId)) {
      results.push({ userId: String(userId).slice(0, 64), outcome: 'not_found', message: 'Not a registered user.' });
      continue;
    }
    try {
      const { body } = await addWorkspaceMember(actorId, workspaceId, userId);
      results.push({ userId, outcome: body.duplicate ? 'pending' : 'invited', user: body.user });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof HttpError ? err.message : 'Could not invite this person.';
      const outcome: InviteOutcome =
        userId === actorId ? 'self' : status === 404 ? 'not_found' : status === 409 && /already a member/.test(message) ? 'member' : status === 409 ? 'unavailable' : 'failed';
      results.push({ userId, outcome, message });
    }
  }
  const count = (o: InviteOutcome) => results.filter((r) => r.outcome === o).length;
  return { results, summary: { invited: count('invited'), pending: count('pending'), member: count('member'), failed: results.length - count('invited') - count('pending') - count('member') } };
};

export interface DetachResult {
  // Every channel/DM room of this workspace the user was in (all revoked).
  channelIds: string[];
  // Group DMs the user was removed from (remaining participants are notified).
  groupDMIds: string[];
  // Batch 3/C: projects of this workspace the user belonged to (memberships
  // ended with the workspace membership; project audiences are notified).
  projectIds: string[];
}

/**
 * Removes a user from a workspace in one transaction: their WorkspaceMember
 * row plus their memberships in the workspace's public channels and group
 * DMs. 1:1 DM rows are kept so the other participant's history stays intact
 * — access to them is still denied, because every content check requires
 * workspace membership (getChannelAccess).
 */
export const detachFromWorkspace = async (userId: string, workspaceId: string): Promise<DetachResult> => {
  const channels = await prisma.channel.findMany({
    where: { workspaceId, members: { some: { userId } } },
    select: { id: true, isDM: true, isGroupDM: true },
  });
  const detachable = channels.filter((c) => !c.isDM || c.isGroupDM).map((c) => c.id);
  const projects = await prisma.projectMember.findMany({
    where: { userId, project: { workspaceId } },
    select: { projectId: true },
  });
  await prisma.$transaction([
    prisma.channelMember.deleteMany({ where: { userId, channelId: { in: detachable } } }),
    // Project roles are only meaningful inside the workspace (lib/policy also
    // ignores a stale row). A departing project OWNER leaves the project
    // ownerless; workspace/organization managers can assign a new owner.
    prisma.projectMember.deleteMany({ where: { userId, project: { workspaceId } } }),
    prisma.workspaceMember.delete({ where: { userId_workspaceId: { userId, workspaceId } } }),
  ]);
  return {
    channelIds: channels.map((c) => c.id),
    groupDMIds: channels.filter((c) => c.isGroupDM).map((c) => c.id),
    projectIds: projects.map((p) => p.projectId),
  };
};

const loadWorkspaceForMembershipChange = async (workspaceId: string) => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, name: true, ownerId: true, isDefault: true },
  });
  if (!workspace) throw new HttpError(404, 'Workspace not found');
  // Every account can open the Default Workspace (requireWorkspaceAccess
  // bypass), so removing a membership row there would not revoke anything.
  if (workspace.isDefault) {
    throw new HttpError(400, 'Membership of the default workspace cannot be changed — every account can access it.');
  }
  return workspace;
};

export const removeWorkspaceMember = async (actorId: string, workspaceId: string, targetId: string) => {
  if (!isUuid(targetId)) throw new HttpError(400, 'Invalid user id.');
  const workspace = await loadWorkspaceForMembershipChange(workspaceId);
  if (targetId === actorId) throw new HttpError(400, 'Use "Leave workspace" to remove yourself.');

  // Batch 3/E: lib/policy decides (workspace owner/admins, and organization
  // OWNER/ADMINs who needn't be workspace members) — no inline role checks.
  const actor = await loadWorkspaceActor(actorId, workspaceId);
  assertWorkspace(actor, 'workspace.removeMember');
  const target = await prisma.workspaceMember.findUnique({
    where: { userId_workspaceId: { userId: targetId, workspaceId } },
    include: { user: { select: { username: true } } },
  });
  if (!target) throw new HttpError(404, 'This person is not a member of this workspace.');
  const targetRole = targetId === workspace.ownerId ? 'OWNER' : target.role;
  if (targetRole === 'OWNER') throw new HttpError(403, 'The workspace owner cannot be removed.');
  if (!canRemoveWorkspaceMember(actor, { userId: targetId, role: targetRole })) {
    throw new HttpError(403, 'Only the workspace owner or organization admins can remove an admin.');
  }

  const result = await detachFromWorkspace(targetId, workspaceId);
  await logAuditEvent(
    actorId,
    'REMOVE_WORKSPACE_MEMBER',
    'USER',
    targetId,
    `Removed "${target.user.username}" from workspace "${workspace.name}"`
  );
  return result;
};

export const leaveWorkspace = async (userId: string, workspaceId: string) => {
  const workspace = await loadWorkspaceForMembershipChange(workspaceId);
  if (workspace.ownerId === userId) {
    throw new HttpError(400, 'The owner cannot leave the workspace. Delete it or transfer ownership instead.');
  }
  const membership = await prisma.workspaceMember.findUnique({ where: { userId_workspaceId: { userId, workspaceId } } });
  if (!membership) throw new HttpError(404, 'You are not a member of this workspace.');
  return detachFromWorkspace(userId, workspaceId);
};

const assertRegularChannel = (access: ChannelAccess) => {
  if (access.isDM) throw new HttpError(400, 'Use the conversation participant controls for direct messages.');
  if (isGeneralChannel({ name: access.name, isDM: access.isDM })) {
    throw new HttpError(400, 'Everyone in the workspace stays in General.');
  }
};

export const leaveChannel = async (userId: string, access: ChannelAccess) => {
  assertRegularChannel(access);
  // Batch 3/D: the owner transfers ownership first unless nobody else is left.
  await assertCanLeaveChannel(userId, access.channelId);
  await prisma.channelMember.delete({ where: { userId_channelId: { userId, channelId: access.channelId } } });
};

// Channel member removal moved to channels/channelManagement.service.ts
// (Batch 3/D, lib/policy channel rules).

/**
 * Workspace role change (Batch 3/B): ADMIN ⇄ MEMBER. Decided by lib/policy —
 * the workspace owner or organization owners/admins; never the owner's own
 * role, never your own. Ownership transfer is not part of this endpoint.
 */
export const changeWorkspaceMemberRole = async (actorId: string, workspaceId: string, targetId: string, rawRole: unknown) => {
  if (!isUuid(targetId)) throw new HttpError(400, 'Invalid user id.');
  if (rawRole !== 'ADMIN' && rawRole !== 'MEMBER') throw new HttpError(400, 'role must be ADMIN or MEMBER.');
  const actor = await loadWorkspaceActor(actorId, workspaceId);
  const target = await prisma.workspaceMember.findUnique({
    where: { userId_workspaceId: { userId: targetId, workspaceId } },
    select: { role: true, user: { select: { username: true } }, workspace: { select: { ownerId: true, name: true } } },
  });
  if (!target) throw new HttpError(404, 'This person is not a member of this workspace.');
  const targetRole = target.workspace.ownerId === targetId ? 'OWNER' : target.role;
  if (!canChangeWorkspaceRole(actor, { userId: targetId, role: targetRole })) {
    throw new HttpError(403, 'Only the workspace owner or organization admins can change roles (never the owner\'s or your own).');
  }
  // Stage 1 (T.19): a workspace ADMIN can invite, add and manage members, so
  // only Team Leads (or Company Admins) may be given it — explicit
  // authorization of a fellow lead by the owner. Demotion is never limited.
  if (rawRole === 'ADMIN') assertCanHoldElevatedRole(await loadHierarchyActor(targetId), 'workspace');
  await prisma.workspaceMember.update({
    where: { userId_workspaceId: { userId: targetId, workspaceId } },
    data: { role: rawRole },
  });
  await logAuditEvent(actorId, 'CHANGE_WORKSPACE_ROLE', 'USER', targetId, `"${target.user.username}" is now ${rawRole} in "${target.workspace.name}"`);
  const payload = { workspaceId, userId: targetId, role: rawRole };
  emitToWorkspace(workspaceId, 'workspace:member_updated', payload);
  return payload;
};

export { HttpError };
