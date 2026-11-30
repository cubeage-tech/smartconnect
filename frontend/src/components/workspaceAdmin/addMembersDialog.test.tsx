import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import axios from 'axios';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetHierarchyCache } from '../../hooks/useHierarchy';
import type { WorkspaceAdminAccess } from '../../lib/adminAccess';
import type { WorkspaceSettings } from '../../lib/api';
import { AddMembersDialog } from './AddMembersDialog';
import { WorkspaceMembersPanel } from './WorkspaceMembersPanel';

/**
 * The one Add members dialog (People → Add members, Settings → Members → Add
 * people / Add team member, "Invite your team"): two tabs over the existing
 * endpoints — Existing users (registered people, invited in one request) and
 * Invite new people (e-mail: accounts for a Team Lead, invitations for any
 * other manager). Each tab keeps its state while switching, and nothing is
 * sent before the manager confirms.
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
const api = vi.mocked(axios, true);

const people = [
  { id: 'u1', username: 'ada', displayName: 'Ada Lovelace', avatarId: null, isMember: false, invitationPending: false },
  { id: 'u2', username: 'bee', displayName: 'Bee Kay', avatarId: null, isMember: false, invitationPending: false },
];
let hierarchy: Record<string, unknown> = { role: 'MEMBER', canCreateWorkspaces: false, canProvisionMembers: false };

beforeEach(() => {
  resetHierarchyCache();
  hierarchy = { role: 'MEMBER', canCreateWorkspaces: false, canProvisionMembers: false };
  api.get.mockImplementation(async (url: string) => {
    if (url === '/api/workspaces/w1/member-candidates') return { data: { users: people, nextCursor: null } };
    if (url === '/api/workspaces/w1/members') return { data: { members: [], nextCursor: null } };
    if (url === '/api/me/hierarchy') return { data: hierarchy };
    if (url === '/api/workspaces/w1/member-invitations') return { data: [] };
    throw { response: { status: 404, data: { error: `No route ${url}` } } };
  });
});
afterEach(() => vi.resetAllMocks());

const open = (props: Partial<Parameters<typeof AddMembersDialog>[0]> = {}) => {
  const handlers = { onClose: vi.fn(), onChanged: vi.fn(), onCreated: vi.fn() };
  render(<AddMembersDialog workspaceId="w1" workspaceName="Design" canProvision={false} {...handlers} {...props} />);
  return { ...handlers, dialog: screen.getByRole('dialog', { name: 'Add members' }) };
};
const tab = (dialog: HTMLElement, name: string) => within(dialog).getByRole('tab', { name });

describe('Add members — the unified dialog', () => {
  it('two tabs: Existing users (the cursor in the search) and Invite new people; switching keeps each tab’s state and leaves focus on the tabs', async () => {
    const { dialog } = open();
    expect(tab(dialog, 'Existing users')).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tab(dialog, 'Existing users').id);
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Search people'));
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /Invite Ada Lovelace/ }));
    expect(within(dialog).getByText('1 selected')).toBeInTheDocument();

    tab(dialog, 'Invite new people').focus();
    fireEvent.click(tab(dialog, 'Invite new people'));
    expect(document.activeElement).toBe(tab(dialog, 'Invite new people')); // not pulled into the form
    fireEvent.change(within(dialog).getByLabelText('E-mail addresses'), { target: { value: 'sam@acme.io' } });

    fireEvent.click(tab(dialog, 'Existing users'));
    expect(within(dialog).getByRole('checkbox', { name: /Invite Ada Lovelace/ })).toBeChecked();
    expect(within(dialog).getByText('1 selected')).toBeInTheDocument();
    fireEvent.click(tab(dialog, 'Invite new people'));
    expect(within(dialog).getByLabelText('E-mail addresses')).toHaveValue('sam@acme.io');
    // The list was loaded once, not again on every switch.
    expect(api.get.mock.calls.filter(([url]) => url === '/api/workspaces/w1/member-candidates')).toHaveLength(1);
  });

  it('Existing users: a failed load says so with Try again — never "No one found" — and the retry loads the people', async () => {
    // e.g. the database behind the API is missing a migration: the server answers a generic 500.
    let fail = true;
    const base = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (url, config) => {
      if (url === '/api/workspaces/w1/member-candidates' && fail) {
        throw { isAxiosError: true, response: { status: 500, data: { error: 'Something went wrong on our side. Please try again.' } } };
      }
      return base(url, config);
    });
    const { dialog } = open();
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load people");
    expect(alert).toHaveTextContent('Something went wrong on our side. Please try again.');
    expect(within(dialog).queryByText('No one found')).toBeNull();
    expect(within(dialog).queryByText(/Nobody else has an active account yet/)).toBeNull();

    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByRole('checkbox', { name: /Ada Lovelace/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('opened on Invite new people: the cursor is in the addresses, and the people list is not loaded until its tab is shown', async () => {
    const { dialog } = open({ initialTab: 'new' });
    expect(tab(dialog, 'Invite new people')).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(within(dialog).getByLabelText('E-mail addresses'));
    expect(api.get).not.toHaveBeenCalled();
    fireEvent.click(tab(dialog, 'Existing users'));
    expect(await within(dialog).findByText('Ada Lovelace')).toBeInTheDocument();
  });

  it('Existing users: cancelling the confirmation sends nothing and keeps the selection', async () => {
    const { dialog } = open();
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /Invite Ada Lovelace/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Invite Bee Kay/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send 2 invitations' }));
    const confirmation = await screen.findByRole('dialog', { name: 'Invite 2 people to Design?' });
    expect(confirmation).toHaveTextContent('joins as a Member only after accepting it');
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Invite 2 people to Design?' })).not.toBeInTheDocument());
    expect(api.post).not.toHaveBeenCalled();
    expect(within(dialog).getByText('2 selected')).toBeInTheDocument();
  });

  it('Invite new people, for a manager who is not a Team Lead: e-mail invitations only (never an account), each address with its own result, failures retried', async () => {
    api.post.mockImplementation(async (url: string, body?: unknown) => {
      const email = (body as { email: string }).email;
      if (url !== '/api/workspaces/w1/invites') throw new Error(`unexpected POST ${url}`);
      if (email === 'new@acme.io') return { data: { success: true, id: 'i1', emailSent: false, emailUnavailable: true, existingAccount: false, inviteLink: 'https://app.example/invite/i1' } };
      if (email === 'omar@acme.io') return { data: { success: true, id: 'i2', emailSent: true, existingAccount: true } };
      if (email === 'cy@acme.io') throw { response: { status: 400, data: { error: 'This user is already a member of this workspace.' } } };
      throw { response: { status: 500, data: { error: 'Database unavailable' } } };
    });
    const { dialog, onChanged } = open({ initialTab: 'new' });
    expect(dialog).toHaveTextContent('Invite people to Design by e-mail.');
    expect(within(dialog).queryByLabelText(/Display name/)).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Role')).toHaveValue('Member');
    fireEvent.change(within(dialog).getByLabelText('E-mail addresses'), { target: { value: 'new@acme.io omar@acme.io cy@acme.io flaky@acme.io' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send invitations' }));
    const confirmation = await screen.findByRole('dialog', { name: 'Invite 4 people to Design?' });
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Send invitations' }));

    const results = await within(dialog).findByRole('list', { name: 'Results' });
    const row = (email: string) => within(results).getByText(email).closest('li') as HTMLElement;
    expect(row('new@acme.io')).toHaveTextContent('Invitation created — no e-mail was sent; share the invitation link');
    expect(within(row('new@acme.io')).getByRole('button', { name: 'Copy invitation link for new@acme.io' })).toBeInTheDocument();
    expect(row('omar@acme.io')).toHaveTextContent('Already has an account — invitation sent by e-mail and in SmartConnect; they accept it there');
    expect(row('cy@acme.io')).toHaveTextContent('Already a member of Design');
    expect(row('flaky@acme.io')).toHaveTextContent('Database unavailable');
    expect(api.post.mock.calls.map(([url]) => url)).toEqual(Array(4).fill('/api/workspaces/w1/invites'));
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Retry: back to the form with only the address that failed.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry failed addresses' }));
    expect(within(dialog).getByLabelText('E-mail addresses')).toHaveValue('flaky@acme.io');
  });

  it('Invite new people, for a Team Lead: new addresses get a Member account (the confirmation says so)', async () => {
    const { dialog } = open({ initialTab: 'new', canProvision: true });
    expect(within(dialog).getByLabelText(/Display name/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('E-mail addresses'), { target: { value: 'mia@acme.io' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add members' }));
    expect(await screen.findByRole('dialog', { name: 'Add mia@acme.io to Design?' })).toHaveTextContent('New addresses get a Member account and an activation e-mail');
  });
});

describe('Settings → Members: the same dialog', () => {
  const settings = { id: 'w1', name: 'Design', isDefault: false } as unknown as WorkspaceSettings;
  const access = (canManageInvitations: boolean) =>
    ({
      isMember: true,
      isOrganizationManager: false,
      canEditSettings: canManageInvitations,
      canChangeRoles: false,
      canRemoveMembers: false,
      canManageInvitations,
      canDelete: false,
      canLeave: true,
    }) satisfies WorkspaceAdminAccess;
  const Where = () => <output data-testid="where">{useLocation().search}</output>;
  const renderPanel = (canManage: boolean, path = '/w1/settings?tab=members') =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <WorkspaceMembersPanel workspaceId="w1" settings={settings} access={access(canManage)} viewerId="me" socket={null} />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    );

  it('"Add people" opens Add members on Existing users', async () => {
    renderPanel(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Add people' }));
    const dialog = screen.getByRole('dialog', { name: 'Add members' });
    expect(tab(dialog, 'Existing users')).toHaveAttribute('aria-selected', 'true');
    expect(await within(dialog).findByText('Ada Lovelace')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/api/workspaces/w1/member-candidates', { params: { q: '' } }); // this workspace
  });

  it('a Team Lead’s "Add team member" opens the same dialog on Invite new people, with account creation', async () => {
    hierarchy = { role: 'TEAM_LEAD', canCreateWorkspaces: true, canProvisionMembers: true };
    renderPanel(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Add team member' }));
    const dialog = screen.getByRole('dialog', { name: 'Add members' });
    expect(tab(dialog, 'Invite new people')).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByLabelText(/Display name/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Add members' })).toBeInTheDocument();
  });

  it('"Invite your team" (?add=people) opens it on Existing users, once', async () => {
    renderPanel(true, '/w1/settings?tab=members&add=people');
    const dialog = await screen.findByRole('dialog', { name: 'Add members' });
    expect(tab(dialog, 'Existing users')).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('?tab=members'));
  });

  it('someone who cannot manage invitations gets neither button, and ?add=people opens nothing', async () => {
    renderPanel(false, '/w1/settings?tab=members&add=people');
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/workspaces/w1/members', expect.anything()));
    await act(async () => undefined);
    expect(screen.queryByRole('button', { name: 'Add people' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add team member' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Add members' })).not.toBeInTheDocument();
  });
});
