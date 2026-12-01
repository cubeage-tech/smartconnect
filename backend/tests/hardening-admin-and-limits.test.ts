import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app } from '../app';
import { isHandledEvent, takeSocketEventBudget } from '../sockets/rateLimit';
import { addToWorkspace, createDM, createWorkspace, seedMessage } from './collab-helpers';
import { authHeader, createAndLoginUser } from './helpers';
import { emitAck, nextEvent, collect, useSocketHarness } from './socket-harness';

/**
 * Overnight hardening (2026-12-01): admin announcements stay out of private
 * conversations; the admin channel-list update reaches admin panels only;
 * event names without a handler don't get their own rate-limit budget; long
 * search terms are bounded.
 */
const { connect } = useSocketHarness();

describe('admin announcements', () => {
  it('cannot be posted into a direct message (channels only)', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const a = await createAndLoginUser();
    const b = await createAndLoginUser();
    const { workspaceId } = await createWorkspace(a);
    await addToWorkspace(b, workspaceId);
    const dm = await createDM(a, b, workspaceId);
    const res = await request(app).post('/api/admin/broadcast').set(authHeader(admin.token)).send({ channelId: dm.id, content: 'Hello from admin' });
    expect(res.status).toBe(400);
    const { prisma } = await import('../lib/prisma');
    expect(await prisma.message.count({ where: { channelId: dm.id, senderId: admin.user.id } })).toBe(0);
  });
});

describe('admin channel deletion over the socket', () => {
  it('tells admin panels only — not every connected user of every workspace', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const owner = await createAndLoginUser();
    const bystander = await createAndLoginUser();
    const { workspaceId } = await createWorkspace(owner);
    const extra = await request(app).post('/api/channels').set(authHeader(owner.token)).send({ workspaceId, name: `to-delete-${Date.now()}` });
    const adminConn = await connect(admin);
    const bystanderConn = await connect(bystander);
    const adminHears = nextEvent<{ channelId: string }>(adminConn.socket, 'admin:channel:list:updated');
    const bystanderHears = collect(bystanderConn.socket, 'admin:channel:list:updated', 1200);
    adminConn.socket.emit('admin:channel:deleted', extra.body.id);
    expect((await adminHears).channelId).toBe(extra.body.id);
    expect(await bystanderHears).toEqual([]);
  });

  it('ignores ids that are not channel ids', async () => {
    const admin = await createAndLoginUser({ role: 'ADMIN' });
    const conn = await connect(admin);
    const errors = nextEvent<string>(conn.socket, 'error');
    conn.socket.emit('admin:channel:deleted', { not: 'an id' });
    expect(await errors).toBe('Channel not found');
  });
});

describe('socket rate limits', () => {
  it('only events this connection handles are counted (invented names get no budget or key)', async () => {
    const owner = await createAndLoginUser();
    const conn = await connect(owner);
    // A handled event, and a made-up one, on the server side of that connection.
    const handled = { listeners: (event: string) => (event === 'message:send' ? [() => undefined] : []) };
    expect(isHandledEvent(handled, 'message:send')).toBe(true);
    expect(isHandledEvent(handled, 'made-up-event')).toBe(false);
    expect(isHandledEvent(handled, 'x'.repeat(65))).toBe(false);
    expect(isHandledEvent(handled, '')).toBe(false);
    // A real message still goes through.
    const { workspaceId, generalChannelId } = await createWorkspace(owner);
    await seedMessage(generalChannelId, workspaceId, owner.user.id, 'warm-up');
    const ack = await emitAck(conn.socket, 'message:send', { channelId: generalChannelId, content: 'still works' });
    expect(ack.ok).toBe(true);
  });

  it('an inherited property name is not mistaken for a configured limit', () => {
    // '__proto__' / 'constructor' used to read Object.prototype as the limit (NaN comparisons).
    expect(takeSocketEventBudget('u-proto', 'constructor')).toBe(true);
    expect(takeSocketEventBudget('u-proto', '__proto__')).toBe(true);
  });
});

describe('message search', () => {
  it('a very long search term is bounded, not an error', async () => {
    const owner = await createAndLoginUser();
    const { generalChannelId } = await createWorkspace(owner);
    const res = await request(app)
      .get(`/api/channels/${generalChannelId}/search`)
      .query({ q: 'a'.repeat(5000) })
      .set(authHeader(owner.token));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});
