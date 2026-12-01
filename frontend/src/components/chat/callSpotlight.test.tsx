import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallOverlay } from './CallOverlay';

/**
 * Spotlight view: when a participant presents their screen, everyone else
 * sees it large (and whole) on a stage with the other tiles in a strip; any
 * tile can be maximized, and "Back to the grid" returns to the grid.
 */
const auth = vi.hoisted(() => ({ user: { id: 'me', username: 'mia' } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

class FakeSocket {
  private handlers = new Map<string, Set<(payload: unknown) => void>>();
  sent: { event: string; payload: Record<string, unknown> }[] = [];
  on(event: string, fn: (payload: unknown) => void) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(fn);
    return this;
  }
  off(event: string, fn: (payload: unknown) => void) {
    this.handlers.get(event)?.delete(fn);
    return this;
  }
  emit(event: string, payload: Record<string, unknown>) {
    this.sent.push({ event, payload });
    return this;
  }
  receive(event: string, payload: unknown) {
    this.handlers.get(event)?.forEach((fn) => fn(payload));
  }
  emitted(event: string) {
    return this.sent.filter((s) => s.event === event).map((s) => s.payload);
  }
}

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];
  remoteDescription: unknown = null;
  connectionState = 'new';
  onicecandidate: unknown = null;
  ontrack: ((event: { streams: unknown[]; track: unknown }) => void) | null = null;
  onconnectionstatechange: unknown = null;
  addTrack = vi.fn();
  setRemoteDescription = vi.fn(async (description: unknown) => {
    this.remoteDescription = description;
  });
  setLocalDescription = vi.fn(async () => undefined);
  createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'local-offer' }));
  createAnswer = vi.fn(async () => ({ type: 'answer', sdp: 'local-answer' }));
  addIceCandidate = vi.fn(async () => undefined);
  close = vi.fn();
  getSenders = () => [];
  constructor() {
    FakePeerConnection.instances.push(this);
  }
}

const CHANNEL = 'chan-1';
const localTrack = { kind: 'audio', enabled: true, stop: vi.fn() };
const localStream = { getTracks: () => [localTrack], getAudioTracks: () => [localTrack], getVideoTracks: () => [] };
const remoteStream = () => {
  const audio = { kind: 'audio', enabled: true };
  const video = { kind: 'video', enabled: true };
  return { id: Math.random().toString(36), getTracks: () => [audio, video], getAudioTracks: () => [audio], getVideoTracks: () => [video] };
};

beforeEach(() => {
  FakePeerConnection.instances = [];
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  vi.stubGlobal('RTCSessionDescription', class { constructor(init: object) { Object.assign(this, init); } });
  vi.stubGlobal('RTCIceCandidate', class { constructor(init: object) { Object.assign(this, init); } });
  vi.stubGlobal(
    'AudioContext',
    class {
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() { return { fftSize: 0, smoothingTimeConstant: 0, getByteFrequencyData() {} }; }
      close() { return Promise.resolve(); }
    }
  );
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn(async () => localStream) }, configurable: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const deliver = async (socket: FakeSocket, event: string, payload: unknown) => {
  await act(async () => {
    socket.receive(event, payload);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

/** A call with two other people (bob, carl), both connected and sending video. */
const callWithTwoPeople = async () => {
  const socket = new FakeSocket();
  render(<CallOverlay channelId={CHANNEL} callType="audio" socket={socket as unknown as Socket} onEndCall={vi.fn()} workspaceId="ws-1" />);
  await waitFor(() => expect(socket.emitted('webrtc:join')).toHaveLength(1));
  await deliver(socket, 'webrtc:existing-participants', {
    participants: [
      { socketId: 'peer-b', userId: 'u-b', username: 'bob', media: { audio: true, video: true } },
      { socketId: 'peer-c', userId: 'u-c', username: 'carl', media: { audio: true, video: true } },
    ],
  });
  await waitFor(() => expect(FakePeerConnection.instances).toHaveLength(2));
  await act(async () => {
    FakePeerConnection.instances.forEach((pc) => {
      const stream = remoteStream();
      pc.ontrack?.({ streams: [stream], track: stream.getVideoTracks()[0] });
    });
  });
  await screen.findByText('carl');
  return socket;
};

const layout = () => document.querySelector('[data-layout]')?.getAttribute('data-layout');
const tile = (name: string) => document.querySelector(`[data-tile="${name}"]`) as HTMLElement;
const presents = (socket: FakeSocket, socketId: string, on: boolean) =>
  deliver(socket, 'webrtc:media-state', { channelId: CHANNEL, socketId, audio: true, video: true, screen: on });

describe('CallOverlay spotlight', () => {
  it('puts a shared screen on the stage for everyone else, whole and marked as presenting', async () => {
    const socket = await callWithTwoPeople();
    expect(layout()).toBe('grid');

    await presents(socket, 'peer-c', true);

    expect(layout()).toBe('spotlight');
    expect(tile('carl').dataset.variant).toBe('stage');
    expect(within(tile('carl')).getByText('Presenting')).toBeInTheDocument();
    // A shared screen is letterboxed, never cropped; cameras still fill their tiles.
    expect(tile('carl').querySelector('video')).toHaveClass('object-contain');
    expect(tile('bob').querySelector('video')).toHaveClass('object-cover');
    expect(tile('bob').dataset.variant).toBe('strip');
    expect(within(screen.getByRole('group', { name: 'Other participants' })).getByText('mia (You)')).toBeInTheDocument();

    await presents(socket, 'peer-c', false);
    expect(layout()).toBe('grid');
  });

  it('lets anyone maximize a tile, and go back to the grid', async () => {
    const socket = await callWithTwoPeople();

    fireEvent.click(screen.getByRole('button', { name: 'Maximize bob' }));
    expect(layout()).toBe('spotlight');
    expect(tile('bob').dataset.variant).toBe('stage');

    fireEvent.click(within(tile('bob')).getByRole('button', { name: 'Back to the grid' }));
    expect(layout()).toBe('grid');

    // Double-clicking a tile does the same.
    fireEvent.doubleClick(tile('carl'));
    expect(tile('carl').dataset.variant).toBe('stage');
    fireEvent.doubleClick(tile('carl'));
    expect(layout()).toBe('grid');

    // During a presentation, maximizing someone else swaps them onto the stage…
    await presents(socket, 'peer-c', true);
    fireEvent.click(screen.getByRole('button', { name: 'Maximize bob' }));
    expect(tile('bob').dataset.variant).toBe('stage');
    expect(tile('carl').dataset.variant).toBe('strip');
    // …and "Back to the grid" really means the grid, until the screen is maximized again.
    fireEvent.click(within(tile('bob')).getByRole('button', { name: 'Back to the grid' }));
    expect(layout()).toBe('grid');
    fireEvent.click(screen.getByRole('button', { name: 'Maximize carl' }));
    expect(tile('carl').dataset.variant).toBe('stage');

    // A maximized presentation ends with it…
    await presents(socket, 'peer-c', false);
    expect(layout()).toBe('grid');
    // …but a maximized camera stays maximized.
    fireEvent.click(screen.getByRole('button', { name: 'Maximize bob' }));
    await presents(socket, 'peer-c', true);
    await presents(socket, 'peer-c', false);
    expect(tile('bob').dataset.variant).toBe('stage');
  });

  it('brings a new presentation to the stage even after the last one was sent back to the grid', async () => {
    const socket = await callWithTwoPeople();
    await presents(socket, 'peer-c', true);
    fireEvent.click(within(tile('carl')).getByRole('button', { name: 'Back to the grid' }));
    expect(layout()).toBe('grid');

    await presents(socket, 'peer-c', false);
    await presents(socket, 'peer-b', true);
    expect(tile('bob').dataset.variant).toBe('stage');
  });

  it('shows who is presenting to someone who joins mid-presentation', async () => {
    const socket = new FakeSocket();
    render(<CallOverlay channelId={CHANNEL} callType="audio" socket={socket as unknown as Socket} onEndCall={vi.fn()} workspaceId="ws-1" />);
    await waitFor(() => expect(socket.emitted('webrtc:join')).toHaveLength(1));
    await deliver(socket, 'webrtc:existing-participants', {
      participants: [{ socketId: 'peer-c', userId: 'u-c', username: 'carl', media: { audio: true, video: true, screen: true } }],
    });
    await waitFor(() => expect(FakePeerConnection.instances).toHaveLength(1));
    await act(async () => {
      const stream = remoteStream();
      FakePeerConnection.instances[0].ontrack?.({ streams: [stream], track: stream.getVideoTracks()[0] });
    });
    await screen.findByText('carl');
    expect(layout()).toBe('spotlight');
    expect(within(tile('carl')).getByText('Presenting')).toBeInTheDocument();
  });
});
