import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupWorkspacesByAccess } from '../../lib/adminAccess';
import type { Workspace } from '../../types';
import { AddMembersModal } from '../workspaceAdmin/AddMembersModal';
import { UserManagement } from './UserManagement';

/** P2 — admin provisioning UI, "Add people" (an invitation the person accepts), and the access-grouped workspace rail. */

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    defaults: { headers: { common: {} } },
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn(), eject: vi.fn() } },
  },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'admin-1', username: 'root', role: 'ADMIN' } }) }));
vi.mock('../../hooks/useSocket', () => ({ useSocket: () => null }));
const api = vi.mocked(axios, true);

const user = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  username: `user_${id}`,
  loginId: `${id}@2003`,
  displayName: null,
  role: 'USER',
  status: 'ACTIVE',
  createdAt: '2026-11-01T00:00:00.000Z',
  workspaceCount: 1,
  ...extra,
});

beforeEach(() => {
  api.get.mockImplementation(async (url: string) => {
    if (url === '/api/admin/users') return { data: { users: [user('a1', { displayName: 'Ada Lovelace' }), user('b2', { status: 'SUSPENDED' })], nextCursor: null } };
    if (url === '/api/admin/users/a1') {
      return {
        data: {
          ...user('a1', { displayName: 'Ada Lovelace' }),
          createdBy: 'root',
          workspaces: [
            { workspaceId: 'w0', name: 'SmartConnect Collab', shared: true, role: 'MEMBER', joinedAt: '2026-11-01T00:00:00.000Z' },
            { workspaceId: 'w1', name: 'Acme Engineering', shared: false, role: 'OWNER', joinedAt: '2026-11-02T00:00:00.000Z' },
          ],
        },
      };
    }
    throw new Error(`unexpected GET ${url}`);
  });
});
afterEach(() => vi.resetAllMocks());

describe('Admin user management (P2)', () => {
  it('lists accounts from the server with display names, logins and statuses', async () => {
    render(<UserManagement />);
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText(/a1@2003/)).toBeInTheDocument();
    expect(screen.getByText('SUSPENDED')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/api/admin/users', { params: { limit: 50 } });
  });

  it('creates an account with exactly the entered credentials and confirms it', async () => {
    api.post.mockResolvedValue({ data: user('s3', { username: 'sam' }) });
    render(<UserManagement />);
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('button', { name: /Create user/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Create user' });
    const submit = within(dialog).getByRole('button', { name: /Create user/ });
    expect(submit).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Username'), { target: { value: 'sam' } });
    fireEvent.change(within(dialog).getByLabelText(/Login/), { target: { value: 'sam@2003' } });
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: 'sam123' } });
    fireEvent.change(within(dialog).getByLabelText(/Display name/), { target: { value: 'Sam Patel' } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/api/admin/users', { username: 'sam', loginId: 'sam@2003', password: 'sam123', status: 'ACTIVE', displayName: 'Sam Patel' })
    );
    expect(await screen.findByText('sam was created and can sign in now.')).toBeInTheDocument();
    expect(screen.queryByText('sam123')).toBeNull(); // the password is never echoed
  });

  it('keeps Create disabled for a too-short password and shows the server error', async () => {
    api.post.mockRejectedValue({ response: { status: 409, data: { error: 'That username is already taken.' } } });
    render(<UserManagement />);
    await screen.findByText('Ada Lovelace');
    fireEvent.click(screen.getByRole('button', { name: /Create user/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Create user' });
    fireEvent.change(within(dialog).getByLabelText('Username'), { target: { value: 'sam' } });
    fireEvent.change(within(dialog).getByLabelText(/Login/), { target: { value: 'sam@2003' } });
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: '123' } });
    expect(within(dialog).getByRole('button', { name: /Create user/ })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: '123456' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Create user/ }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('That username is already taken.');
  });

  it('shows who created an account and its workspaces, and sets a new password', async () => {
    api.post.mockResolvedValue({ data: { updated: true } });
    render(<UserManagement />);
    fireEvent.click(await screen.findByText('Ada Lovelace'));
    const dialog = await screen.findByRole('dialog', { name: 'Ada Lovelace' });
    expect(await within(dialog).findByText(/by root/)).toBeInTheDocument();
    expect(within(dialog).getByText('Acme Engineering')).toBeInTheDocument();
    expect(within(dialog).getByText('Shared')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Set a new password'), { target: { value: 'fresh-pass' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Set password/ }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/api/admin/users/a1/password', { password: 'fresh-pass' }));
    expect(await within(dialog).findByText(/New password set/)).toBeInTheDocument();
  });
});

describe('Add people (P2): browse, select several, send invitations', () => {
  const people = [
    { id: 'u1', username: 'ada', displayName: 'Ada Lovelace', avatarId: null, isMember: false, invitationPending: false },
    { id: 'u2', username: 'bee', displayName: 'Bee Kay', avatarId: null, isMember: false, invitationPending: false },
    { id: 'u3', username: 'cy', displayName: null, avatarId: null, isMember: true, invitationPending: false },
    { id: 'u4', username: 'dee', displayName: null, avatarId: null, isMember: false, invitationPending: true },
  ];
  const listResponse = (users = people, nextCursor: string | null = null) => ({ data: { users, nextCursor } });
  const open = (onInvited = vi.fn()) => {
    render(<AddMembersModal workspaceId="ws1" workspaceName="Acme" onClose={vi.fn()} onInvited={onInvited} />);
    return onInvited;
  };
  const box = (name: RegExp) => screen.getByRole('checkbox', { name });
  /** The confirmation shown before anything is sent; confirms it. */
  const confirmSend = async (title: string, label: string) => {
    const confirmation = await screen.findByRole('dialog', { name: title });
    fireEvent.click(within(confirmation).getByRole('button', { name: label }));
    return confirmation;
  };

  it('lists registered people at once (no typing needed), marking members and pending invitations, which cannot be selected', async () => {
    api.get.mockResolvedValue(listResponse());
    open();
    expect(screen.getByRole('dialog', { name: 'Add members' })).toHaveTextContent('They join when they accept the invitation in SmartConnect.');
    expect(screen.getByRole('tab', { name: 'Existing users' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/api/workspaces/ws1/member-candidates', { params: { q: '' } });
    const list = screen.getByRole('list', { name: 'Registered people' });
    expect(within(list).getByText('@cy').closest('li')).toHaveTextContent('Already a member');
    expect(within(list).getByText('@dee').closest('li')).toHaveTextContent('Invitation pending');
    expect(box(/Invite cy/)).toBeDisabled();
    expect(box(/Invite dee/)).toBeDisabled();
    expect(box(/Invite Ada Lovelace/)).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Send invitations' })).toBeDisabled();
  });

  it('search narrows the list (name, username or full e-mail)', async () => {
    api.get.mockImplementation(async (_url: string, config?: { params?: { q?: string } }) => listResponse(config?.params?.q === 'bee' ? [people[1]] : people));
    open();
    await screen.findByText('Ada Lovelace');
    fireEvent.change(screen.getByLabelText('Search people'), { target: { value: 'bee' } });
    await waitFor(() => expect(screen.queryByText('Ada Lovelace')).not.toBeInTheDocument());
    expect(screen.getByText('Bee Kay')).toBeInTheDocument();
    expect(api.get).toHaveBeenLastCalledWith('/api/workspaces/ws1/member-candidates', { params: { q: 'bee' } });
  });

  it('sends one request for everyone selected, then marks them invited and reports the result', async () => {
    api.get.mockResolvedValue(listResponse());
    api.post.mockResolvedValue({
      data: { results: [{ userId: 'u1', outcome: 'invited' }, { userId: 'u2', outcome: 'invited' }], summary: { invited: 2, pending: 0, member: 0, failed: 0 } },
    });
    const onInvited = open();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(box(/Invite Ada Lovelace/));
    fireEvent.click(box(/Invite Bee Kay/));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 invitations' }));
    // Nothing goes out before the manager confirms; the confirmation names everyone.
    const confirmation = await screen.findByRole('dialog', { name: 'Invite 2 people to Acme?' });
    expect(within(confirmation).getByRole('list', { name: 'Invitations to send' }).textContent).toBe('Ada LovelaceBee Kay');
    expect(api.post).not.toHaveBeenCalled();
    await confirmSend('Invite 2 people to Acme?', 'Send 2 invitations');
    expect(await screen.findByRole('status')).toHaveTextContent('2 invitations sent.');
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/api/workspaces/ws1/members', { userIds: ['u1', 'u2'] });
    expect(onInvited).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText('Invitation sent')).toHaveLength(2);
    expect(box(/Invite Ada Lovelace/)).toBeDisabled(); // cannot be invited twice
    expect(screen.getByRole('button', { name: 'Send invitations' })).toBeDisabled();
  });

  it('a partial failure names the person and keeps them selected to retry; the others are invited', async () => {
    api.get.mockResolvedValue(listResponse());
    api.post.mockResolvedValue({
      data: {
        results: [
          { userId: 'u1', outcome: 'invited' },
          { userId: 'u2', outcome: 'unavailable', message: 'That account is not active and cannot join this workspace.' },
        ],
        summary: { invited: 1, pending: 0, member: 0, failed: 1 },
      },
    });
    const onInvited = open();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(box(/Invite Ada Lovelace/));
    fireEvent.click(box(/Invite Bee Kay/));
    fireEvent.click(screen.getByRole('button', { name: 'Send 2 invitations' }));
    await confirmSend('Invite 2 people to Acme?', 'Send 2 invitations');
    expect(await screen.findByRole('status')).toHaveTextContent('1 invitation sent. 1 invitation could not be sent — see below.');
    expect(screen.getByText('@bee').closest('li')).toHaveTextContent('That account is not active and cannot join this workspace.');
    expect(box(/Invite Bee Kay/)).toBeChecked();
    expect(screen.getByRole('button', { name: 'Send 1 invitation' })).toBeEnabled();
    expect(onInvited).toHaveBeenCalledTimes(1);
  });

  it('shows why the invitations could not be sent at all', async () => {
    api.get.mockResolvedValue(listResponse());
    api.post.mockRejectedValue({ response: { status: 403, data: { error: 'Only workspace admins can invite people.' } } });
    open();
    await screen.findByText('Ada Lovelace');
    fireEvent.click(box(/Invite Ada Lovelace/));
    fireEvent.click(screen.getByRole('button', { name: 'Send 1 invitation' }));
    await confirmSend('Invite Ada Lovelace to Acme?', 'Send 1 invitation');
    expect(await screen.findByRole('alert')).toHaveTextContent('Only workspace admins can invite people.');
    expect(box(/Invite Ada Lovelace/)).toBeChecked();
  });

  it('loads the next page of people', async () => {
    api.get.mockImplementation(async (_url: string, config?: { params?: { cursor?: string } }) =>
      config?.params?.cursor === 'bee' ? listResponse([{ ...people[0], id: 'u5', username: 'eve', displayName: 'Eve Ng' }]) : listResponse(people.slice(0, 2), 'bee')
    );
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Show more people' }));
    expect(await screen.findByText('Eve Ng')).toBeInTheDocument();
    expect(api.get).toHaveBeenLastCalledWith('/api/workspaces/ws1/member-candidates', { params: { q: '', cursor: 'bee' } });
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more people' })).not.toBeInTheDocument();
  });
});

describe('workspace rail grouping (P2)', () => {
  const ws = (id: string, extra: Partial<Workspace>) => ({ id, name: id, isDefault: false, isOwner: false, ...extra }) as Workspace;

  it('orders SmartConnect Collab, then my workspaces, then those shared with me — omitting empty groups', () => {
    const groups = groupWorkspacesByAccess([ws('joined', {}), ws('collab', { isDefault: true }), ws('owned', { isOwner: true })]);
    expect(groups.map((g) => [g.label, g.workspaces.map((w) => w.id)])).toEqual([
      ['SmartConnect Collab', ['collab']],
      ['My workspaces', ['owned']],
      ['Shared with me', ['joined']],
    ]);
    expect(groupWorkspacesByAccess([ws('owned', { isOwner: true })]).map((g) => g.key)).toEqual(['mine']);
  });
});
