import type { Workspace, WorkspaceMember } from '../../types';
import { http, seg } from './http';
import type { Page } from './organizations';

/** GET /api/workspaces — the caller's workspaces with roles, organization and capabilities. */
export const listWorkspaces = () => http.get<Workspace[]>('/api/workspaces');

/** POST /api/workspaces — inside an existing organization this needs organization OWNER/ADMIN. */
export const createWorkspace = (input: { name: string; organizationId?: string; description?: string }) =>
  http.post<{ workspace: Workspace; generalChannel: { id: string; name: string } }>('/api/workspaces', input);

export const deleteWorkspace = (workspaceId: string) => http.delete<{ message: string }>(`/api/workspaces/${seg(workspaceId)}`);

export const leaveWorkspace = (workspaceId: string) =>
  http.post<{ left: boolean; workspaceId: string }>(`/api/workspaces/${seg(workspaceId)}/leave`);

export type ChannelCreationPolicy = 'MEMBERS' | 'ADMINS';
export type WorkspaceRole = 'OWNER' | 'ADMIN' | 'MEMBER';

export interface WorkspaceSettingsCapabilities {
  canUpdateSettings: boolean;
  canChangeRoles: boolean;
  canRemoveMembers: boolean;
  canCreateChannel: boolean;
}

/**
 * GET /api/workspaces/:id/settings (workspace.viewSettings: members and
 * organization OWNER/ADMINs). Shape verified against
 * workspaces.service.ts#getWorkspaceSettings.
 */
export interface WorkspaceSettings {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  isDefault: boolean;
  channelCreationPolicy: ChannelCreationPolicy;
  createdAt: string;
  owner: { id: string; username: string } | null;
  organization: { id: string; name: string; isDefault: boolean } | null;
  _count: { members: number };
  /** The caller's workspace role; null for an organization manager who isn't a member. */
  myRole: WorkspaceRole | null;
  organizationRole: 'OWNER' | 'ADMIN' | 'MEMBER' | null;
  /** T.36: false when the server has no e-mail provider, so invitation e-mails cannot be sent. */
  emailInvitationsAvailable?: boolean;
  capabilities: WorkspaceSettingsCapabilities;
}

export const getWorkspaceSettings = (workspaceId: string) => http.get<WorkspaceSettings>(`/api/workspaces/${seg(workspaceId)}/settings`);

export const updateWorkspaceSettings = (
  workspaceId: string,
  patch: Partial<{ name: string; description: string | null; channelCreationPolicy: ChannelCreationPolicy }>
) => http.patch<WorkspaceSettings>(`/api/workspaces/${seg(workspaceId)}`, patch);

/** GET /api/workspaces/:id/members?q=&cursor=&limit= (workspace.viewMembers). */
export const listWorkspaceMembers = async (
  workspaceId: string,
  params: { q?: string; cursor?: string | null; limit?: number } = {}
): Promise<Page<WorkspaceMember>> => {
  const query: Record<string, string | number> = {};
  if (params.q) query.q = params.q;
  if (params.cursor) query.cursor = params.cursor;
  if (params.limit) query.limit = params.limit;
  const res = await http.get<{ members: WorkspaceMember[]; nextCursor: string | null }>(
    `/api/workspaces/${seg(workspaceId)}/members`,
    Object.keys(query).length ? query : undefined
  );
  return { items: res.members, nextCursor: res.nextCursor };
};

/** PATCH …/members/:userId { role } — workspace OWNER or organization OWNER/ADMIN; never the owner or yourself. */
export const changeWorkspaceRole = (workspaceId: string, userId: string, role: 'ADMIN' | 'MEMBER') =>
  http.patch<{ workspaceId: string; userId: string; role: 'ADMIN' | 'MEMBER' }>(
    `/api/workspaces/${seg(workspaceId)}/members/${seg(userId)}`,
    { role }
  );

export const removeWorkspaceMember = (workspaceId: string, userId: string) =>
  http.delete<{ removed: boolean; workspaceId: string; userId: string }>(`/api/workspaces/${seg(workspaceId)}/members/${seg(userId)}`);

// Kept here for existing callers; invitations.ts owns the invitation endpoints.
export { getInviteLink } from './invitations';

// ---- P2: direct membership (workspace managers; enforced by the server) ----
export interface MemberCandidate {
  id: string;
  username: string;
  displayName: string | null;
  /** Their public profile photo (an attachment id), if they set one. */
  avatarId?: string | null;
  /** Already in this workspace: listed, never selectable. */
  isMember?: boolean;
  /** An invitation to this workspace is already pending for them. */
  invitationPending?: boolean;
}

/**
 * "Add people": active registered accounts, 20 per page in username order —
 * all of them with no query, or those matching the username, display name or
 * the exact login. Members and pending invitations are marked; the caller is
 * never listed; no login or e-mail is returned.
 */
export const searchMemberCandidates = (workspaceId: string, q: string, cursor?: string | null) =>
  http.get<{ users: MemberCandidate[]; nextCursor?: string | null }>(`/api/workspaces/${seg(workspaceId)}/member-candidates`, cursor ? { q, cursor } : { q });

/** What happened to each selected person when invitations were sent. */
export type InviteOutcome = 'invited' | 'pending' | 'member' | 'unavailable' | 'not_found' | 'self' | 'failed';
export interface BulkInvitationResult {
  results: { userId: string; outcome: InviteOutcome; message?: string; user?: { id: string; username: string; displayName: string | null } }[];
  summary: { invited: number; pending: number; member: number; failed: number };
}

/** Invites several existing accounts at once (one invitation each; each joins as a MEMBER when it accepts). */
export const inviteRegisteredUsers = (workspaceId: string, userIds: string[]) =>
  http.post<BulkInvitationResult>(`/api/workspaces/${seg(workspaceId)}/members`, { userIds });

/** Settings → Members → Add people: the invitation created for an existing account (never its login or link). */
export interface RegisteredUserInvitation {
  invited: true;
  invitationId: string;
  /** True when an invitation was already pending — it is returned instead of a new one. */
  duplicate: boolean;
  emailSent: boolean;
  user: { id: string; username: string; displayName: string | null };
}

/** Invites an existing account to the workspace; it joins as a MEMBER when it accepts. */
export const inviteRegisteredUser = (workspaceId: string, userId: string) =>
  http.post<RegisteredUserInvitation>(`/api/workspaces/${seg(workspaceId)}/members`, { userId });
