import { fireEvent, render, screen } from '@testing-library/react';
import { lazy, Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary, isChunkLoadError } from './ErrorBoundary';

/**
 * A screen whose code file disappeared (the app was redeployed while the tab
 * was open) must offer a reload: "Try again" only re-rendered, and React.lazy
 * keeps the failed import, so it failed the same way forever.
 */
const reload = vi.fn();

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  Object.defineProperty(window, 'location', { value: { ...window.location, reload }, configurable: true, writable: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  reload.mockClear();
});

describe('ErrorBoundary', () => {
  it('a screen whose code is gone after a redeploy offers a reload, not an endless retry', async () => {
    const Gone = lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/ProjectsPage-abc123.js')));
    render(
      <ErrorBoundary region="this page">
        <Suspense fallback={null}>
          <Gone />
        </Suspense>
      </ErrorBoundary>
    );
    expect(await screen.findByText('SmartConnect was updated')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('any other error keeps "Try again", which re-renders the region', () => {
    let broken = true;
    const Flaky = () => {
      if (broken) throw new Error('bad data');
      return <p>Recovered</p>;
    };
    render(
      <ErrorBoundary region="messages">
        <Flaky />
      </ErrorBoundary>
    );
    expect(screen.getByText('Couldn’t show messages')).toBeInTheDocument();
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Recovered')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it('recognises chunk-load failures from Chrome, Firefox and Safari', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/a.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: https://x/a.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
  });
});
