import { lazy } from 'react';
import { Navigate, Outlet, useMatch } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { WorkspacesProvider } from '../pages/workspace/WorkspacesProvider';
import { ProtectedRoute } from './ProtectedRoute';

// Its own chunk: people who are signed in never download the marketing page.
const LandingPage = lazy(() => import('../pages/landing/LandingPage').then((m) => ({ default: m.LandingPage })));

/** Opened as an installed app (Add to Home Screen), not in a browser tab. */
const isInstalledApp = () =>
  (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

/**
 * The element of every signed-in route (router.tsx), and of "/".
 *
 * "/" is the public SmartConnect website for visitors who are not signed in
 * (no session token at all). Everyone else gets exactly what this route
 * always did: ProtectedRoute (session check, sign-in redirect, the
 * "can't reach SmartConnect" screen) around the shared workspace list, and
 * "/" then redirects into a workspace. Every other path keeps its guard —
 * only "/" is ever public. The installed app opens on "/" (its start_url),
 * so there signed-out people still go to the sign-in page.
 */
export const HomeGate = () => {
  const atHome = useMatch('/');
  const { token, user } = useAuth();
  if (atHome && !token && !user) return isInstalledApp() ? <Navigate to="/login" replace /> : <LandingPage />;
  return (
    <ProtectedRoute>
      <WorkspacesProvider>
        <Outlet />
      </WorkspacesProvider>
    </ProtectedRoute>
  );
};
