import { act, renderHook, waitFor } from '@testing-library/react';
import axios from 'axios';
import { ReactNode } from 'react';
import { toast } from 'react-toastify';
import type { Socket } from 'socket.io-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { groupWorkspacesByAccess } from '../../lib/adminAccess';
import type { Workspace } from '../../types';
import { useWorkspaceLiveUpdates, useWorkspaces, WorkspacesProvider } from './WorkspacesProvider';

/**
 * Workspace invitations, live: one accepted in another tab or window adds the
 * workspace to this tab's list (under "Shared with me") without a reload;
 * someone answering an invitation this user sent shows a toast.
 */
vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), defaults: { headers: { common: {} } } } }));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
const api = vi.mocked(axios, true);

class FakeSocket {
  private handlers = new Map<string, Set<(payload: unknown) => void>>();
  on(event: string, fn: (payload: unknown) => void) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(fn);
    return this;
  }
  off(event: string, fn: (payload: unknown) => void) {
    this.handlers.get(event)?.delete(fn);
    return this;
  }
  emit(event: string, payload: unknown) {
    this.handlers.get(event)?.forEach((fn) => fn(payload));
  }
  listenerCount(event: string) {
    return this.handlers.get(event)?.size ?? 0;
  }
}

const ws = (id: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: id.toUpperCase(), slug: id, ownerId: 'o', ...extra });
const wrapper = ({ children }: { children: ReactNode }) => <WorkspacesProvider>{children}</WorkspacesProvider>;

beforeEach(() => vi.clearAllMocks());

describe('workspace invitations, live', () => {
  it('an invitation accepted in another tab adds the workspace here, under "Shared with me", without a reload', async () => {
    api.get.mockResolvedValueOnce({ data: [ws('mine', { isOwner: true })] });
    const socket = new FakeSocket();
    const { result, unmount } = renderHook(
      () => {
        useWorkspaceLiveUpdates(socket as unknown as Socket, 'me');
        return useWorkspaces();
      },
      { wrapper }
    );
    await waitFor(() => expect(result.current.workspaces).toHaveLength(1));

    // A new invitation (or a revoked one) does not change the workspace list.
    act(() => socket.emit('invitations:changed', { workspaceId: 'launch' }));
    act(() => socket.emit('invitations:changed', { workspaceId: 'launch', state: 'declined' }));
    expect(api.get).toHaveBeenCalledTimes(1);

    api.get.mockResolvedValueOnce({ data: [ws('mine', { isOwner: true }), ws('launch', { name: 'Launch', isOwner: false })] });
    act(() => socket.emit('invitations:changed', { workspaceId: 'launch', state: 'accepted' }));
    await waitFor(() => expect(result.current.getWorkspace('launch')).toMatchObject({ name: 'Launch' }));
    expect(groupWorkspacesByAccess(result.current.workspaces).map((g) => [g.label, g.workspaces.map((w) => w.id)])).toEqual([
      ['My workspaces', ['mine']],
      ['Shared with me', ['launch']],
    ]);

    unmount();
    expect(socket.listenerCount('invitations:changed')).toBe(0);
    expect(socket.listenerCount('invitation:responded')).toBe(0);
  });

  it('tells the inviter when someone accepts or declines their invitation', async () => {
    api.get.mockResolvedValueOnce({ data: [ws('launch', { isOwner: true })] });
    const socket = new FakeSocket();
    renderHook(() => useWorkspaceLiveUpdates(socket as unknown as Socket, 'lead'), { wrapper });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));

    act(() =>
      socket.emit('invitation:responded', { invitationId: 'i1', workspaceId: 'launch', workspaceName: 'Launch', state: 'accepted', invitee: { id: 'u1', username: 'ada', displayName: 'Ada Lovelace' } })
    );
    expect(toast.success).toHaveBeenCalledWith('Ada Lovelace accepted your invitation to join Launch.', { toastId: 'invitation-responded-i1' });

    act(() =>
      socket.emit('invitation:responded', { invitationId: 'i2', workspaceId: 'launch', workspaceName: 'Launch', state: 'declined', invitee: { id: 'u2', username: 'bee', displayName: null } })
    );
    expect(toast.info).toHaveBeenCalledWith('bee declined your invitation to Launch.', { toastId: 'invitation-responded-i2' });
    expect(api.get).toHaveBeenCalledTimes(1); // the inviter's own list does not change
  });
});
