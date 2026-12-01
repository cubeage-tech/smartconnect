import { io as ioClient, Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import { prisma } from '../lib/prisma';
import { addToWorkspace, createWorkspace } from './collab-helpers';
import { createAndLoginUser } from './helpers';
import { useSocketHarness } from './socket-harness';

/**
 * A socket whose setup fails after the handshake (a database blip while it is
 * subscribed to its channels, or counted as online) used to stay connected but
 * deaf — in no channel or workspace room, never told to backfill — for the
 * rest of the session. The server now ends it, so the client reconnects
 * (hooks/useSocket.ts) and the setup runs again.
 */
const { connect, url } = useSocketHarness();

type Delegate = { findMany: (args: unknown) => Promise<unknown> };
const channelMembers = prisma.channelMember as unknown as Delegate;
const workspaceMembers = prisma.workspaceMember as unknown as Delegate;
const real = { channelMembers: channelMembers.findMany, workspaceMembers: workspaceMembers.findMany };
afterEach(() => {
  channelMembers.findMany = real.channelMembers;
  workspaceMembers.findMany = real.workspaceMembers;
});

/** `delegate.findMany` fails once for `userId`'s calls whose select is exactly `field`. */
const failOnce = (delegate: Delegate, original: Delegate['findMany'], target: unknown, userId: string, field: string) => {
  let failed = false;
  delegate.findMany = (args: unknown) => {
    const a = args as { where?: { userId?: string }; select?: Record<string, unknown> };
    if (!failed && a?.where?.userId === userId && Object.keys(a.select ?? {}).join() === field) {
      failed = true;
      return Promise.reject(new Error('simulated database blip'));
    }
    return original.call(target, args);
  };
};

const open = (token: string) =>
  ioClient(url(), { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });

const endedByServer = (socket: Socket) =>
  new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the server kept the socket')), 5000);
    socket.once('disconnect', (reason) => {
      clearTimeout(timer);
      resolve(reason);
    });
  });

const member = async () => {
  const owner = await createAndLoginUser();
  const { workspaceId, generalChannelId } = await createWorkspace(owner);
  const user = await createAndLoginUser();
  await addToWorkspace(user, workspaceId, [generalChannelId]);
  return user;
};

describe('socket setup failures', () => {
  it('a failed channel subscription ends the socket (never left connected but deaf)', async () => {
    const user = await member();
    failOnce(channelMembers, real.channelMembers, prisma.channelMember, user.user.id, 'channelId');
    const socket = open(user.token);
    expect(await endedByServer(socket)).toBe('io server disconnect');
    // The retry (what the client does next) is set up normally.
    const again = await connect(user);
    expect(again.channelIds.length).toBeGreaterThan(0);
  });

  it('a failed presence setup ends the socket too', async () => {
    const user = await member();
    failOnce(workspaceMembers, real.workspaceMembers, prisma.workspaceMember, user.user.id, 'workspaceId');
    const socket = open(user.token);
    expect(await endedByServer(socket)).toBe('io server disconnect');
    const again = await connect(user);
    expect(again.presence.some((p) => p.id === user.user.id)).toBe(true);
  });
});
