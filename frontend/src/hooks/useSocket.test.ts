import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Production incident 2026-11-23: on networks where the WebSocket handshake
 * to the API fails (while HTTPS works), the client used to retry WebSocket
 * forever and never fall back to HTTP long-polling — pages loaded over REST,
 * but no live event ever arrived, so new messages appeared only after a
 * reload. The connection must fall back to polling.
 */
const ioMock = vi.hoisted(() =>
  vi.fn(() => ({ on: vi.fn(), off: vi.fn(), disconnect: vi.fn(), connect: vi.fn(), io: { on: vi.fn(), off: vi.fn() } }))
);
vi.mock('socket.io-client', () => ({ io: ioMock }));
vi.mock('axios', () => ({ default: { get: vi.fn(() => Promise.resolve()) } }));

import { useSocket } from './useSocket';

afterEach(() => ioMock.mockClear());

describe('useSocket transports', () => {
  it('tries WebSocket first and falls back to HTTP long-polling when it fails', () => {
    renderHook(() => useSocket('token-1'));
    expect(ioMock).toHaveBeenCalledTimes(1);
    const options = (ioMock.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    expect(options.transports).toEqual(['websocket', 'polling']);
    expect(options.tryAllTransports).toBe(true);
    expect(options.auth).toEqual({ token: 'token-1' });
    expect(options.reconnectionAttempts).toBe(Infinity);
  });

  it('opens no connection without a session', () => {
    renderHook(() => useSocket(null));
    expect(ioMock).not.toHaveBeenCalled();
  });
});

/** A socket stand-in that records listeners, so tests can play the server's part. */
const fakeSocket = () => {
  const handlers = new Map<string, ((arg?: unknown) => void)[]>();
  const socket = {
    connected: false,
    active: true,
    on: vi.fn((event: string, fn: (arg?: unknown) => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
      return socket;
    }),
    off: vi.fn(),
    disconnect: vi.fn(),
    connect: vi.fn(),
    io: { on: vi.fn(), off: vi.fn() },
    fire: (event: string, arg?: unknown) => handlers.get(event)?.forEach((fn) => fn(arg)),
  };
  return socket;
};

describe('useSocket recovery when the server refuses or ends the connection', () => {
  afterEach(() => vi.useRealTimers());

  it('retries a connection the server refused (e.g. "Authentication unavailable"), with growing delays', async () => {
    vi.useFakeTimers();
    const socket = fakeSocket();
    ioMock.mockImplementationOnce(() => socket as never);
    renderHook(() => useSocket('token-1'));

    socket.active = false; // refused by the server's check: socket.io will not retry by itself
    socket.fire('connect_error', new Error('Authentication unavailable. Please retry.'));
    vi.advanceTimersByTime(999);
    expect(socket.connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(socket.connect).toHaveBeenCalledTimes(1);

    socket.fire('connect_error', new Error('Authentication unavailable. Please retry.'));
    vi.advanceTimersByTime(1999);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(socket.connect).toHaveBeenCalledTimes(2);

    // Fully set up again: the next problem starts from the short delay.
    socket.fire('subscriptions:ready', { channelIds: [] });
    socket.fire('connect_error', new Error('Authentication unavailable. Please retry.'));
    vi.advanceTimersByTime(1000);
    expect(socket.connect).toHaveBeenCalledTimes(3);
  });

  it('leaves network failures to socket.io’s own reconnection', () => {
    vi.useFakeTimers();
    const socket = fakeSocket();
    ioMock.mockImplementationOnce(() => socket as never);
    renderHook(() => useSocket('token-1'));
    socket.active = true; // still reconnecting by itself
    socket.fire('connect_error', new Error('websocket error'));
    vi.advanceTimersByTime(60_000);
    expect(socket.connect).not.toHaveBeenCalled();
  });

  it('reconnects after the server ended the connection, never in a tight loop, and stops when signed out', () => {
    vi.useFakeTimers();
    const socket = fakeSocket();
    ioMock.mockImplementationOnce(() => socket as never);
    const { unmount } = renderHook(() => useSocket('token-1'));
    socket.active = false;
    socket.fire('disconnect', 'io server disconnect');
    socket.fire('disconnect', 'io server disconnect'); // a second one while waiting adds no extra attempt
    vi.advanceTimersByTime(1000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    socket.fire('disconnect', 'io server disconnect');
    unmount(); // signed out (or the token changed) while waiting
    vi.advanceTimersByTime(60_000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    expect(socket.disconnect).toHaveBeenCalled();
  });

  it('caps the delay at 30 seconds', () => {
    vi.useFakeTimers();
    const socket = fakeSocket();
    ioMock.mockImplementationOnce(() => socket as never);
    renderHook(() => useSocket('token-1'));
    socket.active = false;
    for (let i = 0; i < 8; i++) {
      socket.fire('connect_error', new Error('Authentication unavailable. Please retry.'));
      vi.advanceTimersByTime(30_000);
    }
    expect(socket.connect).toHaveBeenCalledTimes(8);
  });
});
