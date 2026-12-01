import { afterEach, describe, expect, it } from 'vitest';
import { prisma } from '../lib/prisma';
import { addToWorkspace, createWorkspace } from './collab-helpers';
import { createAndLoginUser } from './helpers';
import { emitAck, nextEvent, useSocketHarness } from './socket-harness';

/**
 * A message that is stored must reach the others even if its live fan-out
 * hits a database blip — and the sender must not be told to retry a message
 * that was in fact sent (the retry was a duplicate that broadcast nothing).
 */
const { connect } = useSocketHarness();

// Prisma's model methods can't be restored by vi.restoreAllMocks (the delegate is a proxy), so the
// method is swapped by hand and put back after each test.
const channelDelegate = prisma.channel as unknown as { findUnique: (args: unknown) => Promise<unknown> };
const realFindUnique = channelDelegate.findUnique;
afterEach(() => {
  channelDelegate.findUnique = realFindUnique;
});

/** Makes the fan-out's first lookup (the channel's project, nothing else) fail `times` times. */
const failFanOutLookup = (times: number) => {
  let left = times;
  const calls: unknown[] = [];
  channelDelegate.findUnique = (args: unknown) => {
    const select = (args as { select?: Record<string, unknown> })?.select ?? {};
    if (left > 0 && Object.keys(select).length === 1 && 'project' in select) {
      left -= 1;
      calls.push(args);
      return Promise.reject(new Error('simulated database blip'));
    }
    return realFindUnique.call(prisma.channel, args);
  };
  return calls;
};

const team = async () => {
  const owner = await createAndLoginUser();
  const { workspaceId, generalChannelId } = await createWorkspace(owner);
  const member = await createAndLoginUser();
  await addToWorkspace(member, workspaceId, [generalChannelId]);
  return { owner, member, generalChannelId };
};

describe('message fan-out failures', () => {
  it('a stored message is acknowledged as sent and still reaches the others (one retry)', async () => {
    const { owner, member, generalChannelId } = await team();
    const sender = await connect(owner);
    const receiver = await connect(member);
    const failed = failFanOutLookup(1);
    const received = nextEvent<{ content: string }>(receiver.socket, 'message:received', (m) => m.content === 'after a blip', 5000);

    const ack = await emitAck(sender.socket, 'message:send', { channelId: generalChannelId, content: 'after a blip', clientId: crypto.randomUUID() });
    expect(ack.ok).toBe(true);
    expect(ack.duplicate).toBeUndefined();
    expect((await received).content).toBe('after a blip');
    expect(failed).toHaveLength(1);
    expect(await prisma.message.count({ where: { channelId: generalChannelId, content: 'after a blip' } })).toBe(1);
  });

  it('when the fan-out keeps failing, the sender is still told the stored message was sent (no retry loop)', async () => {
    const { owner, member, generalChannelId } = await team();
    const sender = await connect(owner);
    await connect(member);
    failFanOutLookup(2);
    const clientId = crypto.randomUUID();
    const ack = await emitAck(sender.socket, 'message:send', { channelId: generalChannelId, content: 'stored anyway', clientId });
    expect(ack.ok).toBe(true);
    // A retry by the client would be recognised as the same message, not stored twice.
    const again = await emitAck(sender.socket, 'message:send', { channelId: generalChannelId, content: 'stored anyway', clientId });
    expect(again).toMatchObject({ ok: true, duplicate: true });
    expect(await prisma.message.count({ where: { channelId: generalChannelId, content: 'stored anyway' } })).toBe(1);
  });
});
