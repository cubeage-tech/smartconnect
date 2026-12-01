import { bcrypt } from '../../lib/passwordHash';
import crypto from 'crypto';
import { Prisma, Role, UserStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { realUsers } from '../../lib/systemAccounts';
import { issuePasswordReset } from '../auth/auth.service';
import { emailDeliveryConfigured } from '../../lib/emailDelivery';
import { revokeAllSessions } from '../../lib/sessions';
import { toCsv } from '../../utils/csv';
import { logAuditEvent } from '../../lib/auditLog';
import { sanitizeMessageHtml } from '../../lib/sanitize';

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const getAdminStats = async () => {
  const [totalUsers, totalChannels, totalMessages, users] = await Promise.all([
    prisma.user.count({ where: realUsers }),
    prisma.channel.count(),
    prisma.message.count(),
    prisma.user.findMany({
      where: realUsers,
      select: { id: true, username: true, email: true, role: true, status: true, createdAt: true },
    }),
  ]);

  return { totalUsers, totalChannels, totalMessages, users };
};

const DAY_ABBREVIATIONS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_MS = 24 * 60 * 60 * 1000;

const startOfDay = (d: Date) => {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy;
};

export const getAnalytics = async () => {
  const today = startOfDay(new Date());
  const sevenDaysAgo = new Date(today.getTime() - 6 * DAY_MS);

  const [totalUsers, totalChannels, totalMessages, dailyRows, nonDmChannels] = await Promise.all([
    // QA M9: people only — the same accounts User Management lists.
    prisma.user.count({ where: realUsers }),
    prisma.channel.count({ where: { isDM: false } }),
    prisma.message.count(),
    // date_trunc groups messages by calendar day server-side — Prisma's
    // groupBy only supports equality grouping on raw columns, not date
    // truncation, so a raw aggregate query is the correct tool here.
    prisma.$queryRaw<{ day: Date; count: bigint }[]>`
      SELECT date_trunc('day', "createdAt") AS day, COUNT(*)::bigint AS count
      FROM "Message"
      WHERE "createdAt" >= ${sevenDaysAgo}
      GROUP BY day
      ORDER BY day ASC
    `,
    // groupBy can't filter on a *related* model's column (Message has no
    // isDM of its own), so the non-DM channel ID list is fetched first and
    // used as an `in` filter below — otherwise DM conversations (which have
    // no real `name`) would compete for "most active channel".
    prisma.channel.findMany({ where: { isDM: false }, select: { id: true, name: true } }),
  ]);

  const topChannelsGrouped = await prisma.message.groupBy({
    by: ['channelId'],
    where: { channelId: { in: nonDmChannels.map((c) => c.id) } },
    _count: { channelId: true },
    orderBy: { _count: { channelId: 'desc' } },
    take: 3,
  });

  // Zero-fill every day in the window — Recharts needs a stable 7-point
  // x-axis, not just the days that happened to have messages.
  const countByDay = new Map(dailyRows.map((r) => [startOfDay(r.day).getTime(), Number(r.count)]));
  const messagesPerDay = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(sevenDaysAgo.getTime() + i * DAY_MS);
    return { date: DAY_ABBREVIATIONS[day.getDay()], count: countByDay.get(day.getTime()) ?? 0 };
  });

  const nameById = new Map(nonDmChannels.map((c) => [c.id, c.name]));
  const topChannels = topChannelsGrouped.map((g) => ({
    id: g.channelId,
    name: nameById.get(g.channelId) ?? 'Unknown',
    messageCount: g._count.channelId,
  }));

  return { totalUsers, totalChannels, totalMessages, messagesPerDay, topChannels };
};

export const exportUsersCsv = async () => {
  const users = await prisma.user.findMany({
    select: { id: true, username: true, email: true, role: true, status: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });

  return toCsv(users, [
    { key: 'id', header: 'ID' },
    { key: 'username', header: 'Username' },
    { key: 'email', header: 'Email' },
    { key: 'role', header: 'Role' },
    { key: 'status', header: 'Status' },
    { key: 'createdAt', header: 'Created At' },
  ]);
};

export const exportChannelsCsv = async () => {
  const channels = await prisma.channel.findMany({
    where: { isDM: false },
    include: { _count: { select: { members: true, messages: true } } },
    orderBy: { createdAt: 'asc' },
  });

  const rows = channels.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    memberCount: c._count.members,
    messageCount: c._count.messages,
    createdAt: c.createdAt,
  }));

  return toCsv(rows, [
    { key: 'id', header: 'ID' },
    { key: 'name', header: 'Name' },
    { key: 'description', header: 'Description' },
    { key: 'memberCount', header: 'Members' },
    { key: 'messageCount', header: 'Messages' },
    { key: 'createdAt', header: 'Created At' },
  ]);
};

const AUDIT_LOG_PAGE_SIZE = 50;

// Same cursor-pagination shape as messages.service.ts's getChannelMessages —
// id as a tiebreaker after createdAt since two log entries can land in the
// same millisecond under a burst of admin actions, and take+1 avoids a
// separate COUNT query just to report hasMore.
/**
 * QA L43: optional filters (an action type, and text that matches the details
 * or the actor), the list of action types for the filter, and — for entries
 * about a user — that user's current username (`targetLabel`), so the log can
 * show a name where older entries only stored an id. Entries themselves are
 * never rewritten (an audit record stays as written).
 */
export const getAuditLogs = async (cursor?: string, filters: { action?: string; q?: string } = {}) => {
  const take = AUDIT_LOG_PAGE_SIZE;
  const action = filters.action?.trim().slice(0, 64) || undefined;
  const q = filters.q?.trim().slice(0, 100) || undefined;
  const where: Prisma.AuditLogWhereInput = {
    ...(action ? { action } : {}),
    ...(q ? { OR: [{ details: { contains: q, mode: 'insensitive' } }, { actor: { username: { contains: q, mode: 'insensitive' } } }] } : {}),
  };

  const [rows, actions] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      include: { actor: { select: { id: true, username: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    }),
    prisma.auditLog.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } }),
  ]);

  const hasMore = rows.length > take;
  const page = rows.slice(0, take);
  const nextCursor = hasMore ? page[page.length - 1].id : null;
  const userIds = [...new Set(page.filter((l) => l.targetType === 'USER' && l.targetId).map((l) => l.targetId!))];
  const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.username]));
  const logs = page.map((l) => ({ ...l, targetLabel: l.targetType === 'USER' && l.targetId ? names.get(l.targetId) ?? null : null }));

  return { logs, nextCursor, hasMore, actions: actions.map((a) => a.action) };
};

const DELETED_USER_EMAIL = 'deleted-user@system.internal';

// The account real messages/channels get reattributed to when their owner is
// permanently deleted, so message history and channel attribution survive
// the deletion instead of violating the RESTRICT constraints on
// Message.senderId / Channel.createdBy (see schema.prisma comments). Created
// lazily on first use, then reused (looked up by its fixed, reserved email).
// It can never log in for real: the password is a random hash nobody knows,
// and it's also flagged status: BANNED as a second line of defense.
const getOrCreateDeletedUserSentinel = async (tx: Prisma.TransactionClient) => {
  const existing = await tx.user.findUnique({ where: { email: DELETED_USER_EMAIL } });
  if (existing) return existing;

  const randomPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
  return tx.user.create({
    data: {
      username: 'deleted_user',
      email: DELETED_USER_EMAIL,
      password: randomPassword,
      status: 'BANNED',
    },
  });
};

// Note on scope: this deliberately does NOT include a "can't remove the last
// admin" count check. Every caller of this function already passed
// `requireAdmin` (so the caller is a real admin) and is blocked from acting
// on themselves above — which means whenever `target.role === 'ADMIN'` here,
// the caller and target are two *distinct* admins, so at least one admin
// always survives the action. A same-admin-count guard would be checking a
// condition that can never be true through these routes; adding it would be
// defending against a scenario this code can't reach, not real protection.
const assertCanModerate = async (adminId: string, targetUserId: string, action: string) => {
  if (adminId === targetUserId) {
    throw new HttpError(400, `You cannot ${action} your own account.`);
  }

  const target = await prisma.user.findUnique({ where: { id: targetUserId } });
  if (!target) throw new HttpError(404, 'User not found.');

  return target;
};

const VALID_STATUSES: string[] = Object.values(UserStatus);

// The "Enforcer" status-update action: suspend, ban, or reinstate a user.
// Kicks their active sockets immediately when moving them off ACTIVE — an
// admin acting on a currently-connected troublemaker shouldn't have to wait
// for that person's token to expire or their client to reconnect.
export const updateUserStatus = async (adminId: string, targetUserId: string, status: string) => {
  if (!VALID_STATUSES.includes(status)) {
    throw new HttpError(400, `Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}`);
  }

  const target = await assertCanModerate(adminId, targetUserId, 'change the status of');

  const updated = await prisma.user.update({
    where: { id: targetUserId },
    data: { status: status as UserStatus },
    select: { id: true, username: true, status: true },
  });

  if (updated.status !== 'ACTIVE') {
    // T.32 (audit H1): end every REST session too, not only live sockets —
    // revokeAllSessions also disconnects the sockets.
    await revokeAllSessions(updated.id);
  }

  const auditAction = updated.status === 'BANNED' ? 'BAN_USER' : updated.status === 'SUSPENDED' ? 'SUSPEND_USER' : 'REACTIVATE_USER';
  await logAuditEvent(adminId, auditAction, 'USER', target.id, `${auditAction === 'REACTIVATE_USER' ? 'Reactivated' : auditAction === 'BAN_USER' ? 'Banned' : 'Suspended'} user "${target.username}" (was ${target.status})`);

  return updated;
};

// Backward-compatible wrapper for the original POST /users/:id/ban route —
// existing admin-panel UI still calls this; new code should hit
// PATCH /users/:id/status directly for the full ACTIVE/SUSPENDED/BANNED range.
export const banUser = (adminId: string, targetUserId: string) =>
  updateUserStatus(adminId, targetUserId, 'BANNED');

// Toggles between USER and ADMIN. Blocked on self for the same reason
// assertCanModerate blocks self-moderation generally: an admin demoting
// themselves could strand the workspace with a role change nobody but
// another admin can undo — so it always has to be another admin doing it.
export const toggleUserRole = async (adminId: string, targetUserId: string) => {
  const target = await assertCanModerate(adminId, targetUserId, 'change the role of');

  const newRole: Role = target.role === 'ADMIN' ? 'USER' : 'ADMIN';
  const updated = await prisma.user.update({
    where: { id: targetUserId },
    data: { role: newRole },
    select: { id: true, username: true, role: true },
  });

  await logAuditEvent(adminId, 'CHANGE_ROLE', 'USER', target.id, `Changed role of "${target.username}" from ${target.role} to ${newRole}`);

  return updated;
};

// Lets an admin trigger the same reset-link flow a user would normally
// request themselves via "Forgot password" — useful when a user is locked
// out and can't reach that flow on their own. Reuses issuePasswordReset
// (auth.service.ts) rather than duplicating the token/email logic.
// QA C2: it said "sent" even when no e-mail service is configured. It now
// says what happened, and points the admin at "Set password…" when no e-mail
// can go out. "Accepted for delivery" is what Brevo's answer means.
export const RESET_EMAIL_UNAVAILABLE =
  'No reset e-mail can be sent: e-mail delivery isn’t configured on this server. Use “Set password…” to give the user a new password instead.';
export const forceResetPassword = async (adminId: string, targetUserId: string) => {
  const target = await assertCanModerate(adminId, targetUserId, 'reset the password for');
  if (!emailDeliveryConfigured()) throw new HttpError(503, RESET_EMAIL_UNAVAILABLE);
  let outcome: 'sent' | 'not_configured';
  try {
    outcome = await issuePasswordReset(target);
  } catch (err) {
    console.error('Admin password reset e-mail was not sent:', (err as Error)?.message ?? err);
    throw new HttpError(502, 'The e-mail service did not accept the reset e-mail. Try again later, or use “Set password…” instead.');
  }
  if (outcome === 'not_configured') throw new HttpError(503, RESET_EMAIL_UNAVAILABLE);
  await logAuditEvent(adminId, 'FORCE_PASSWORD_RESET', 'USER', target.id, `Forced a password reset for "${target.username}"`);
  return { message: `Password reset e-mail accepted for delivery to ${target.email}.` };
};

export const deleteUser = async (adminId: string, targetUserId: string) => {
  const target = await assertCanModerate(adminId, targetUserId, 'delete');

  await prisma.$transaction(async (tx) => {
    const sentinel = await getOrCreateDeletedUserSentinel(tx);

    // Reassign content that must survive the user's removal. ChannelMember
    // and Invitation rows cascade-delete automatically (see schema.prisma) —
    // membership/invite records have no meaning without the member.
    await tx.message.updateMany({ where: { senderId: targetUserId }, data: { senderId: sentinel.id } });
    await tx.channel.updateMany({ where: { createdBy: targetUserId }, data: { createdBy: sentinel.id } });
    // If this user was ever an admin, their own past audit log entries must
    // survive too — same RESTRICT reasoning as messages/channels above.
    await tx.auditLog.updateMany({ where: { actorId: targetUserId }, data: { actorId: sentinel.id } });

    await tx.user.delete({ where: { id: targetUserId } });
  });

  await logAuditEvent(adminId, 'DELETE_USER', 'USER', targetUserId, `Deleted user "${target.username}" (${target.email})`);

  return { message: 'User deleted successfully' };
};

// Posts an announcement into a channel as the admin themselves (not a
// "System" sentinel — the sender is a real, identifiable account, same as
// every other message in this app). Reuses the exact validation/sanitize
// path the live socket message:send handler uses (sockets/messages.handlers.ts),
// so an admin broadcast can't become a fresh XSS vector just because it
// skipped the socket layer.
export const broadcastMessage = async (adminId: string, channelId: string, content: string) => {
  const trimmed = content?.trim();
  if (!trimmed) {
    throw new HttpError(400, 'Broadcast message content is required');
  }

  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { workspaceId: true, name: true, isDM: true } });
  if (!channel) {
    throw new HttpError(404, 'Channel not found');
  }
  // Announcements go to channels. A direct or group conversation is private to
  // its participants (admin search and message moderation exclude DMs too).
  if (channel.isDM) {
    throw new HttpError(400, 'Announcements can only be posted to channels, not to direct messages.');
  }

  const message = await prisma.message.create({
    data: {
      content: sanitizeMessageHtml(trimmed),
      channelId,
      workspaceId: channel.workspaceId,
      senderId: adminId,
    },
    include: { sender: { select: { id: true, username: true } } },
  });

  await logAuditEvent(adminId, 'BROADCAST_MESSAGE', 'CHANNEL', channelId, `Broadcast a message to "#${channel.name ?? channelId}"`);

  return message;
};

export { HttpError };
