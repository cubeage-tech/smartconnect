import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserManagement } from './UserManagement';

/**
 * User Management → an account's ⋮ actions. The menu used to be positioned
 * inside the (overflow-hidden) Accounts card, so for the last accounts most of
 * it was cut off — Reactivate included. It is now rendered over the page and
 * opens upwards when a row is near the bottom of the screen.
 */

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

const account = (n: number, status: 'ACTIVE' | 'SUSPENDED') => ({
  id: `u${n}`,
  username: `member${n}`,
  loginId: `member${n}@example.test`,
  displayName: null,
  role: 'USER',
  status,
  createdAt: '2026-11-01T00:00:00.000Z',
  workspaceCount: 1,
});
// Twelve accounts; the last one is suspended.
const ACCOUNTS = Array.from({ length: 12 }, (_, i) => account(i + 1, i === 11 ? 'SUSPENDED' : 'ACTIVE'));

/** jsdom has no layout: each row's ⋮ sits one 64px row lower; the 12th is at the bottom of an 800px screen. */
const originals = {
  rect: Element.prototype.getBoundingClientRect,
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!,
  offsetWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!,
  innerWidth: window.innerWidth,
  innerHeight: window.innerHeight,
};
beforeEach(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const row = /Actions for member(\d+)/.exec(this.getAttribute('aria-label') ?? '');
    const top = row ? 40 + (Number(row[1]) - 1) * 64 : 0;
    const b = row ? { top, bottom: top + 44, left: 1300, right: 1344 } : { top: 0, bottom: 0, left: 0, right: 0 };
    return { ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON: () => b } as DOMRect;
  };
  Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get(this: Element) { return this.getAttribute('role') === 'menu' ? 7 * 40 + 12 : 0; } });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get(this: HTMLElement) { return this.getAttribute('role') === 'menu' ? 220 : 0; } });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  api.get.mockImplementation(async (url: string) => {
    if (url === '/api/admin/users') return { data: { users: ACCOUNTS, nextCursor: null } };
    throw new Error(`unexpected GET ${url}`);
  });
  api.patch.mockResolvedValue({ data: { updated: true } });
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = originals.rect;
  Object.defineProperty(Element.prototype, 'scrollHeight', originals.scrollHeight);
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originals.offsetWidth);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originals.innerWidth });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: originals.innerHeight });
  vi.resetAllMocks();
});

const openActions = async (username: string) => {
  fireEvent.click(await screen.findByRole('button', { name: `Actions for ${username}` }));
  return screen.getByRole('menu', { name: `Actions for ${username}` });
};

describe('User Management: account actions menu', () => {
  it('first account: opens below its ⋮, over the page (not inside the clipping Accounts card); Suspend works', async () => {
    render(<UserManagement />);
    const menu = await openActions('member1');
    expect(menu).toHaveAttribute('data-side', 'below');
    expect(screen.getByRole('region', { name: 'Accounts' }).contains(menu)).toBe(false);
    expect(screen.queryByRole('menuitem', { name: 'Reactivate' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Suspend' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/admin/users/u1/status', { status: 'SUSPENDED' }));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('last account (suspended, at the bottom of the screen): opens upwards with Reactivate fully on screen and working', async () => {
    render(<UserManagement />);
    const menu = await openActions('member12');
    expect(menu).toHaveAttribute('data-side', 'above');
    const top = parseFloat(menu.style.top);
    const bottom = top + parseFloat(menu.style.maxHeight);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(bottom).toBeLessThanOrEqual(40 + 11 * 64); // ends above its own ⋮, so it never covers it
    expect(screen.queryByRole('menuitem', { name: 'Suspend' })).toBeNull();
    const reactivate = screen.getByRole('menuitem', { name: 'Reactivate' });
    expect(reactivate).toBeEnabled();
    fireEvent.click(reactivate);
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/api/admin/users/u12/status', { status: 'ACTIVE' }));
    // The list is reloaded after the action, as before.
    await waitFor(() => expect(api.get.mock.calls.filter(([url]) => url === '/api/admin/users').length).toBeGreaterThanOrEqual(2));
  });

  it('keeps every existing action for each kind of account', async () => {
    render(<UserManagement />);
    await openActions('member2');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['View details', 'Make platform admin', 'Suspend', 'Ban', 'Set password…', 'Send reset e-mail', 'Delete account']);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    await openActions('member12');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['View details', 'Make platform admin', 'Reactivate', 'Set password…', 'Send reset e-mail', 'Delete account']);
  });
});
