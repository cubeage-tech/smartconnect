import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import axios from 'axios';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { toast } from 'react-toastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityPage } from '../../pages/workspace/ActivityPage';
import { WorkspaceContext, WorkspaceContextValue } from '../../pages/workspace/WorkspaceContext';

/**
 * Activity → Invitations: workspace invitations in the notification centre.
 * Each entry shows its real state; only pending ones can be answered, through
 * the same endpoints as the rail; the list follows changes live.
 */
vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    defaults: { headers: { common: {} } },
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn(), eject: vi.fn() } },
  },
}));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const refresh = vi.fn().mockResolvedValue(undefined);
vi.mock('../../pages/workspace/WorkspacesProvider', () => ({ useWorkspaces: () => ({ workspaces: [], loading: false, refresh }) }));
const api = vi.mocked(axios, true);

const entry = (id: string, state: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'workspace_invitation',
  workspace: { id: `w-${id}`, name: `Space ${id}` },
  inviter: { id: 'l1', username: 'lena', displayName: 'Lena Lead' },
  createdAt: new Date(Date.now() - 3600_000).toISOString(),
  expiresAt: new Date(Date.now() + 13 * 24 * 3600_000).toISOString(),
  state,
  actionable: state === 'pending',
  isMember: state === 'accepted',
  ...extra,
});
const ALL = [entry('a', 'pending'), entry('b', 'accepted'), entry('c', 'revoked'), entry('d', 'expired'), entry('e', 'unavailable'), entry('f', 'declined')];

const handlers: Record<string, (payload: unknown) => void> = {};
const socket = { on: vi.fn((event: string, handler: (payload: unknown) => void) => { handlers[event] = handler; }), off: vi.fn() };
const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
const renderActivity = () =>
  render(
    <WorkspaceContext.Provider value={{ workspaceId: 'w0', socket } as unknown as WorkspaceContextValue}>
      <MemoryRouter initialEntries={['/w0/activity?tab=invitations']}>
        <Routes>
          <Route path="*" element={<><ActivityPage /><Where /></>} />
        </Routes>
      </MemoryRouter>
    </WorkspaceContext.Provider>
  );
const notificationCalls = () => api.get.mock.calls.filter(([url, config]) => url === '/api/invitations/received' && (config as { params?: { all?: string } })?.params?.all === '1');
const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

beforeEach(() => {
  refresh.mockResolvedValue(undefined);
  api.get.mockImplementation(async () => ({ data: ALL }));
});
afterEach(() => vi.clearAllMocks());

describe('Activity → Invitations (notification centre)', () => {
  it('lists every invitation in its real state; the tab counts the ones waiting; only pending ones can be answered', async () => {
    renderActivity();
    expect(await screen.findByText('Space a')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Invitations/ })).toHaveTextContent('Invitations1');
    expect(screen.getByRole('tab', { name: /Invitations/ })).toHaveAttribute('aria-selected', 'true');
    expect(notificationCalls()).toHaveLength(1);

    const pending = row('Space a');
    expect(pending).toHaveTextContent('Workspace invitation');
    expect(pending).toHaveTextContent('Lena Lead invited you to join Space a.');
    expect(within(pending).getByRole('button', { name: 'Accept invitation to Space a' })).toHaveTextContent('Accept invitation');
    expect(within(pending).getByRole('button', { name: 'Decline invitation to Space a' })).toHaveTextContent('Decline invitation');

    expect(row('Space b')).toHaveTextContent('Accepted');
    expect(within(row('Space b')).queryByRole('button', { name: /Accept|Decline/ })).toBeNull();
    expect(within(row('Space b')).getByRole('button', { name: 'Open Space b' })).toBeInTheDocument();
    for (const [name, label, note] of [
      ['Space c', 'Cancelled', 'The invitation was cancelled.'],
      ['Space d', 'Expired', 'This invitation has expired.'],
      ['Space e', 'No longer valid', 'This invitation can no longer be accepted.'],
      ['Space f', 'Declined', ''],
    ]) {
      expect(row(name)).toHaveTextContent(label);
      if (note) expect(row(name)).toHaveTextContent(note);
      expect(within(row(name)).queryAllByRole('button')).toHaveLength(0);
    }
  });

  it('Accept uses the existing endpoint once (a double click sends one), refreshes the workspace list and opens the workspace', async () => {
    let resolve!: (v: unknown) => void;
    api.post.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderActivity();
    const accept = await screen.findByRole('button', { name: 'Accept invitation to Space a' });
    fireEvent.click(accept);
    fireEvent.click(accept);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/api/invitations/received/a/accept', undefined);
    expect(screen.getByRole('button', { name: 'Decline invitation to Space a' })).toBeDisabled();
    await act(async () => resolve({ data: { workspaceId: 'w-a', generalChannelId: 'gen' } }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/w-a/c/gen'));
    expect(refresh).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('You joined Space a.');
  });

  it('Decline uses the existing endpoint and the entry then shows declined', async () => {
    api.post.mockResolvedValue({ data: { id: 'a', state: 'declined' } });
    renderActivity();
    fireEvent.click(await screen.findByRole('button', { name: 'Decline invitation to Space a' }));
    api.get.mockImplementation(async () => ({ data: [entry('a', 'declined'), ...ALL.slice(1)] }));
    await waitFor(() => expect(row('Space a')).toHaveTextContent('Declined'));
    expect(api.post).toHaveBeenCalledWith('/api/invitations/received/a/decline', undefined);
    expect(within(row('Space a')).queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByRole('tab', { name: /Invitations/ })).toHaveTextContent(/^Invitations$/);
  });

  it('follows changes live (another tab answered, the inviter cancelled): the list reloads', async () => {
    renderActivity();
    await screen.findByText('Space a');
    api.get.mockImplementation(async () => ({ data: [entry('a', 'revoked'), ...ALL.slice(1)] }));
    act(() => handlers['invitations:changed']({ workspaceId: 'w-a' }));
    await waitFor(() => expect(row('Space a')).toHaveTextContent('Cancelled'));
    expect(within(row('Space a')).queryAllByRole('button')).toHaveLength(0);
    expect(notificationCalls()).toHaveLength(2);
  });

  it('says so when there are none, and shows a retryable error', async () => {
    api.get.mockImplementation(async () => ({ data: [] }));
    const { unmount } = renderActivity();
    expect(await screen.findByText('No workspace invitations')).toBeInTheDocument();
    unmount();
    api.get.mockRejectedValue({ response: { status: 500, data: { error: 'Database unavailable' } } });
    renderActivity();
    expect(await screen.findByText('Database unavailable')).toBeInTheDocument();
  });
});
