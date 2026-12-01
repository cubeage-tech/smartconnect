import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Component, ErrorInfo, ReactNode } from 'react';
import { isRouteErrorResponse, useRouteError } from 'react-router-dom';
import { Button } from './Button';

/**
 * T.32 (audit M22): a render error no longer replaces the whole app with a
 * blank page or React Router's developer screen. `RouteErrorScreen` is the
 * router's errorElement; `ErrorBoundary` wraps smaller regions (a message
 * list, a panel) so one bad item cannot take the rest of the screen down.
 * No error details are shown to users; they go to the console.
 */
/** A lazily loaded screen whose code file is gone — the app was redeployed since this tab loaded. */
export const isChunkLoadError = (error: unknown) =>
  error instanceof Error && /dynamically imported module|Loading chunk|Importing a module script failed|error loading dynamically imported/i.test(error.message);

const ErrorPanel = ({
  title,
  body,
  onRetry,
  fullPage,
  retryLabel = 'Try again',
}: {
  title: string;
  body: string;
  onRetry: () => void;
  fullPage?: boolean;
  retryLabel?: string;
}) => (
  <div role="alert" className={`flex items-center justify-center bg-surface-secondary px-4 ${fullPage ? 'min-h-screen' : 'h-full min-h-[240px]'}`}>
    <div className="w-full max-w-sm rounded-xl border border-line bg-surface p-6 text-center shadow-sm">
      <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-danger-soft text-danger">
        <AlertTriangle size={18} aria-hidden="true" />
      </span>
      <h1 className="text-base font-semibold text-fg">{title}</h1>
      <p className="mt-1 text-sm text-fg-muted">{body}</p>
      <div className="mt-5 flex justify-center gap-2">
        {fullPage && (
          <Button variant="secondary" size="sm" onClick={() => window.location.assign('/')}>
            Go to start
          </Button>
        )}
        <Button size="sm" icon={<RefreshCw size={14} aria-hidden="true" />} onClick={onRetry}>
          {retryLabel}
        </Button>
      </div>
    </div>
  </div>
);

export const RouteErrorScreen = () => {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) {
    return <ErrorPanel fullPage title="Page not found" body="This page does not exist or has moved." onRetry={() => window.location.assign('/')} />;
  }
  // A failed lazy chunk after a new deployment: reloading fetches the new build.
  const chunkFailed = isChunkLoadError(error);
  if (!chunkFailed) console.error('Unhandled route error:', error);
  return (
    <ErrorPanel
      fullPage
      title={chunkFailed ? 'SmartConnect was updated' : 'Something went wrong'}
      body={chunkFailed ? 'Reload to get the latest version.' : 'This screen hit an unexpected problem. Your data is safe.'}
      onRetry={() => window.location.reload()}
      retryLabel={chunkFailed ? 'Reload' : 'Try again'}
    />
  );
};

interface BoundaryProps {
  children: ReactNode;
  /** Short label of the region, e.g. "messages". */
  region?: string;
  /** Changing this resets the boundary (e.g. the channel id). */
  resetKey?: unknown;
}

export class ErrorBoundary extends Component<BoundaryProps, { failed: boolean; chunkFailed: boolean }> {
  state = { failed: false, chunkFailed: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, chunkFailed: isChunkLoadError(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Render error in ${this.props.region ?? 'a region'}:`, error, info.componentStack);
  }

  componentDidUpdate(prev: BoundaryProps) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false, chunkFailed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    // A screen whose code is gone after a redeploy: re-rendering would fail the
    // same way forever (React.lazy keeps the failed import) — reload instead.
    if (this.state.chunkFailed) {
      return (
        <ErrorPanel title="SmartConnect was updated" body="Reload to get the latest version." onRetry={() => window.location.reload()} retryLabel="Reload" />
      );
    }
    return (
      <ErrorPanel
        title={`Couldn’t show ${this.props.region ?? 'this section'}`}
        body="Something unexpected happened here. The rest of SmartConnect still works."
        onRetry={() => this.setState({ failed: false })}
      />
    );
  }
}
