import axios from 'axios';
import { useEffect, useState } from 'react';
import { io, Socket } from 'socket.io-client';

/**
 * T.32 (audit FE-10): where the real-time server lives. VITE_BACKEND_URL,
 * else the API origin, else — in development only — the local backend. A
 * production build never silently targets localhost; it falls back to its
 * own origin, the same rule the REST client uses.
 */
export const socketServerUrl = (env: { VITE_BACKEND_URL?: string; VITE_API_URL?: string; DEV?: boolean } = import.meta.env) =>
  // Dev: 127.0.0.1 rather than localhost, for the same IPv6 reason as the /api proxy in vite.config.ts.
  env.VITE_BACKEND_URL || env.VITE_API_URL || (env.DEV ? 'http://127.0.0.1:3000' : typeof window !== 'undefined' ? window.location.origin : '');

// Network-level failures (retry silently) vs. refusals by the server's
// authentication check (the session may be over — ask the API).
const TRANSPORT_ERRORS = /xhr poll error|websocket error|timeout|transport/i;
// Reconnecting after the server refused or ended the connection: 1 s, 2 s, 4 s … up to 30 s.
export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;

export const useSocket = (token: string | null) => {
  const [socket, setSocket] = useState<Socket | null>(null);

  useEffect(() => {
    if (!token) return;

    const newSocket = io(socketServerUrl(), {
      auth: { token },
      transports: ['websocket', 'polling'],
      // WebSocket first, but fall back to HTTP long-polling when the WebSocket
      // handshake fails (proxies, firewalls, antivirus and some mobile
      // networks block it while ordinary HTTPS works). Without this,
      // socket.io-client 4.8 retries WebSocket forever and never tries
      // polling: REST keeps working, so pages load, but no live event ever
      // arrives and new messages only show up after a reload.
      tryAllTransports: true,
      reconnection: true,
      // Previously capped at 5 attempts, after which the app silently stopped
      // receiving messages for good (e.g. across a Render cold start).
      // Retry forever with capped exponential backoff instead.
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
    });

    setSocket(newSocket);

    // socket.io retries network failures by itself, but never a connection
    // the server refused (its authentication check — e.g. "Authentication
    // unavailable" during a database blip) or ended (it also ends sockets it
    // couldn't set up). Those are retried here, with capped exponential
    // backoff so a server that keeps refusing isn't hammered; the count
    // resets once a connection is fully set up.
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retries = 0;
    const reconnectSoon = () => {
      if (retryTimer || newSocket.connected) return;
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** retries);
      retries += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!newSocket.connected && !newSocket.active) newSocket.connect();
      }, delay);
    };
    newSocket.on('subscriptions:ready', () => {
      retries = 0;
    });

    // T.32 (audit FE-11): when the server refuses the socket's session, check
    // the session over REST — a 401 there signs the user out (AuthContext's
    // interceptor, which also closes this socket) instead of the socket
    // retrying a dead token forever.
    let lastProbe = 0;
    newSocket.on('connect_error', (err) => {
      console.warn('Socket connection error:', err.message);
      if (!newSocket.active) reconnectSoon();
      if (TRANSPORT_ERRORS.test(err.message) || Date.now() - lastProbe < 15_000) return;
      lastProbe = Date.now();
      axios.get('/api/auth/me').catch(() => undefined);
    });

    newSocket.on('error', (err) => {
      console.warn('Socket reported an error:', err);
    });

    newSocket.on('disconnect', (reason) => {
      // Ended by the server: socket.io won't reconnect by itself.
      if (reason === 'io server disconnect') reconnectSoon();
    });

    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      newSocket.disconnect();
    };
  }, [token]);

  return socket;
};

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

/**
 * Live connection state for UI feedback. "offline" means the browser reports
 * no network at all; "reconnecting" means the socket dropped and is retrying.
 */
export const useConnectionStatus = (socket: Socket | null): ConnectionStatus => {
  const [status, setStatus] = useState<ConnectionStatus>(socket?.connected ? 'connected' : 'connecting');

  useEffect(() => {
    if (!socket) return;
    const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
    let everConnected = socket.connected;
    const refresh = () => {
      if (socket.connected) setStatus('connected');
      else if (isOffline()) setStatus('offline');
      else setStatus(everConnected ? 'reconnecting' : 'connecting');
    };
    const onConnect = () => {
      everConnected = true;
      refresh();
    };

    refresh();
    socket.on('connect', onConnect);
    socket.on('disconnect', refresh);
    socket.io.on('reconnect_attempt', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', refresh);
      socket.io.off('reconnect_attempt', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  }, [socket]);

  return status;
};
