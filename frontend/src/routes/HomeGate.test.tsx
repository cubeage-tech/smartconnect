import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * "/" is the public website only for visitors with no session; every other
 * case is the route's previous behaviour (ProtectedRoute + the workspace list
 * + WorkspaceRedirect), and every other path keeps its guard.
 */

const auth = vi.hoisted(() => ({
  value: { token: null as string | null, user: null as null | { id: string; role: string }, loading: false, sessionError: null as string | null },
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ ...auth.value, retrySession: vi.fn(), logout: vi.fn() }),
}));
vi.mock('../pages/workspace/WorkspacesProvider', () => ({
  WorkspacesProvider: ({ children }: { children: React.ReactNode }) => <div data-testid="workspaces">{children}</div>,
}));
vi.mock('../pages/landing/LandingPage', () => ({ LandingPage: () => <h1>Public landing page</h1> }));

import { HomeGate } from './HomeGate';

const Where = () => <output data-testid="path">{useLocation().pathname}</output>;

const renderAt = (path: string) =>
  render(
    <RouterProvider
      router={createMemoryRouter(
        [
          { path: '/login', element: <Where /> },
          { path: '/admin', element: <Where /> },
          {
            element: (
              <Suspense fallback={<p>loading chunk</p>}>
                <HomeGate />
              </Suspense>
            ),
            children: [
              { path: '/', element: <p>WorkspaceRedirect</p> },
              { path: '/:workspaceId/home', element: <p>Workspace home</p> },
            ],
          },
        ],
        { initialEntries: [path] }
      )}
    />
  );

const signedOut = () => (auth.value = { token: null, user: null, loading: false, sessionError: null });
const signedIn = (role = 'USER') => (auth.value = { token: 'tok', user: { id: 'u1', role }, loading: false, sessionError: null });

afterEach(() => {
  signedOut();
  vi.unstubAllGlobals();
});

describe('HomeGate', () => {
  it('shows the public landing page at "/" to a signed-out visitor', async () => {
    signedOut();
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Public landing page' })).toBeInTheDocument();
    expect(screen.queryByText('WorkspaceRedirect')).toBeNull();
  });

  it('still sends a signed-out visitor of any other app address to sign-in', () => {
    signedOut();
    renderAt('/6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f/home');
    expect(screen.getByTestId('path')).toHaveTextContent('/login');
    expect(screen.queryByText('Workspace home')).toBeNull();
  });

  it('takes a signed-in user from "/" into their workspace, as before', () => {
    signedIn();
    renderAt('/');
    expect(screen.getByText('WorkspaceRedirect')).toBeInTheDocument();
    expect(screen.getByTestId('workspaces')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Public landing page' })).toBeNull();
  });

  it('sends an administrator from "/" to the admin console, as before', () => {
    signedIn('ADMIN');
    renderAt('/');
    expect(screen.getByTestId('path')).toHaveTextContent('/admin');
  });

  it('waits for the session check when a token exists instead of flashing the landing page', () => {
    auth.value = { token: 'tok', user: null, loading: true, sessionError: null };
    renderAt('/');
    expect(screen.getByRole('status')).toHaveTextContent('Loading SmartConnect');
    expect(screen.queryByRole('heading', { name: 'Public landing page' })).toBeNull();
  });

  it('keeps the "can\'t reach SmartConnect" screen when the session cannot be checked', () => {
    auth.value = { token: 'tok', user: null, loading: false, sessionError: 'We could not reach SmartConnect.' };
    renderAt('/');
    expect(screen.getByRole('alert')).toHaveTextContent('Can’t reach SmartConnect');
  });

  it('opens sign-in, not the website, in the installed app', () => {
    signedOut();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)', addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    renderAt('/');
    expect(screen.getByTestId('path')).toHaveTextContent('/login');
  });
});
