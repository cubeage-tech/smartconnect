import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCREEN_SHARE_UNAVAILABLE, SCREEN_SOUND_UNAVAILABLE } from '../../lib/screenShare';
import { CallOverlay } from './CallOverlay';

/**
 * WebRTC negotiation for people without a camera or microphone, screen
 * sharing (with and without sound) and media devices that fail mid-call.
 *
 * The fake connection follows the browser's Unified Plan rules that matter
 * here: an offer only carries a kind of media the offering side added a
 * transceiver for; applying an offer reuses this side's addTrack transceivers
 * and creates receive-only ones for the rest; replaceTrack needs a sender.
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

type FakeTrack = ReturnType<typeof makeTrack>;
const makeTrack = (kind: 'audio' | 'video', label: string = kind) => {
  const ended: (() => void)[] = [];
  const track = {
    kind,
    label,
    enabled: true,
    readyState: 'live' as 'live' | 'ended',
    onended: null as null | (() => void),
    stop: vi.fn(() => {
      track.readyState = 'ended'; // like the browser: stop() does not fire "ended"
    }),
    addEventListener: (type: string, fn: () => void) => {
      if (type === 'ended') ended.push(fn);
    },
    removeEventListener: () => undefined,
    /** The device went away (unplugged, revoked): the browser ends the track and fires "ended". */
    fail: () => {
      track.readyState = 'ended';
      ended.forEach((fn) => fn());
      track.onended?.();
    },
  };
  return track;
};

class FakeMediaStream {
  id = Math.random().toString(36).slice(2);
  private tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) {
    this.tracks = [...tracks];
  }
  getTracks = () => [...this.tracks];
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
  addTrack = (track: FakeTrack) => {
    if (!this.tracks.includes(track)) this.tracks.push(track);
  };
  removeTrack = (track: FakeTrack) => {
    this.tracks = this.tracks.filter((t) => t !== track);
  };
}
const stream = (...tracks: FakeTrack[]) => new FakeMediaStream(tracks) as unknown as MediaStream;

class FakeSender {
  constructor(public track: FakeTrack | null) {}
  replaceTrack = vi.fn(async (track: FakeTrack | null) => {
    this.track = track;
  });
  setStreams = vi.fn();
}
class FakeTransceiver {
  sender: FakeSender;
  receiver: { track: FakeTrack };
  associated = false;
  constructor(
    kind: 'audio' | 'video',
    public direction: string,
    track: FakeTrack | null,
    public viaAddTrack: boolean
  ) {
    this.sender = new FakeSender(track);
    this.receiver = { track: makeTrack(kind, `remote ${kind}`) };
  }
}
/** An offer/answer as the fake sees it: which kinds of media it carries. */
const offer = (...kinds: ('audio' | 'video')[]) => ({ type: 'offer', sdp: kinds.join(','), kinds });

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];
  /** While set, applying a remote description waits for it (an offer still being processed). */
  static gate: Promise<void> | null = null;
  transceivers: FakeTransceiver[] = [];
  remoteDescription: unknown = null;
  connectionState = 'new';
  signalingState = 'stable';
  onicecandidate: unknown = null;
  ontrack: ((event: { streams: unknown[]; track: unknown }) => void) | null = null;
  onconnectionstatechange: unknown = null;
  /** Each kind's direction when the answer was created. */
  answered: string[] = [];
  addTrack = vi.fn((track: FakeTrack) => {
    const t = new FakeTransceiver(track.kind, 'sendrecv', track, true);
    this.transceivers.push(t);
    return t.sender;
  });
  addTransceiver = vi.fn((kind: 'audio' | 'video', init?: { direction?: string }) => {
    const t = new FakeTransceiver(kind, init?.direction ?? 'sendrecv', null, false);
    this.transceivers.push(t);
    return t;
  });
  getTransceivers = () => this.transceivers;
  getSenders = () => this.transceivers.map((t) => t.sender);
  setRemoteDescription = vi.fn(async (description: { type: string; kinds?: ('audio' | 'video')[] }) => {
    if (FakePeerConnection.gate) await FakePeerConnection.gate;
    this.remoteDescription = description;
    if (description.type !== 'offer') return;
    for (const kind of description.kinds ?? []) {
      const reusable = this.transceivers.find((t) => t.viaAddTrack && !t.associated && t.receiver.track.kind === kind);
      if (reusable) reusable.associated = true;
      else {
        const created = new FakeTransceiver(kind, 'recvonly', null, false);
        created.associated = true;
        this.transceivers.push(created);
      }
    }
  });
  setLocalDescription = vi.fn(async () => undefined);
  /** The offer carries every transceiver this side has (the browser's createOffer). */
  createOffer = vi.fn(async () => offer(...this.transceivers.map((t) => t.receiver.track.kind)));
  createAnswer = vi.fn(async () => {
    this.answered = this.transceivers.filter((t) => t.associated).map((t) => `${t.receiver.track.kind}:${t.direction}`);
    return { type: 'answer', sdp: 'answer' };
  });
  addIceCandidate = vi.fn(async () => undefined);
  close = vi.fn();
  constructor() {
    FakePeerConnection.instances.push(this);
  }
  sender(kind: 'audio' | 'video') {
    return this.transceivers.find((t) => t.receiver.track.kind === kind && t.direction === 'sendrecv')!.sender;
  }
}

/** Web Audio stand-in: the screen-sound mixer and the speaking indicator. */
const mixed = { track: makeTrack('audio', 'screen sound + microphone') };
class FakeAudioContext {
  static sources: unknown[][] = [];
  static nodes: { tracks: unknown[]; disconnect: ReturnType<typeof vi.fn> }[] = [];
  /** 'suspended' = a browser that won't start the audio engine (resume() leaves it suspended). */
  static startState = 'running';
  state = FakeAudioContext.startState;
  createMediaStreamSource(source: FakeMediaStream) {
    FakeAudioContext.sources.push(source.getTracks());
    const node = { tracks: source.getTracks(), disconnect: vi.fn(), connect() {} };
    FakeAudioContext.nodes.push(node);
    return node;
  }
  createAnalyser() {
    return { fftSize: 0, smoothingTimeConstant: 0, connect() {}, getByteFrequencyData() {} };
  }
  createMediaStreamDestination() {
    return { stream: new FakeMediaStream([mixed.track]) };
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

const CHANNEL = 'chan-1';
let getUserMedia: ReturnType<typeof vi.fn>;
let getDisplayMedia: ReturnType<typeof vi.fn> | undefined;
let mic: FakeTrack;
let camera: FakeTrack;

beforeEach(() => {
  FakePeerConnection.instances = [];
  FakePeerConnection.gate = null;
  FakeAudioContext.sources = [];
  FakeAudioContext.nodes = [];
  FakeAudioContext.startState = 'running';
  mixed.track = makeTrack('audio', 'screen sound + microphone');
  mic = makeTrack('audio', 'microphone');
  camera = makeTrack('video', 'camera');
  getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) =>
    stream(...(constraints.audio ? [mic] : []), ...(constraints.video ? [camera] : []))
  );
  getDisplayMedia = vi.fn();
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  vi.stubGlobal('RTCSessionDescription', class { constructor(init: object) { Object.assign(this, init); } });
  vi.stubGlobal('RTCIceCandidate', class { constructor(init: object) { Object.assign(this, init); } });
  vi.stubGlobal('MediaStream', FakeMediaStream);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  setMediaDevices();
});

const setMediaDevices = () =>
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia, ...(getDisplayMedia ? { getDisplayMedia } : {}), enumerateDevices: async () => [] },
    configurable: true,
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
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const startCall = async (callType: 'audio' | 'video' = 'video') => {
  const socket = new FakeSocket();
  render(<CallOverlay channelId={CHANNEL} callType={callType} socket={socket as unknown as Socket} onEndCall={vi.fn()} workspaceId="ws-1" />);
  await waitFor(() => expect(socket.emitted('webrtc:join')).toHaveLength(1));
  return socket;
};
/** This person joins a call someone is already in: they make the offer. */
const joinAsOfferer = async (socket: FakeSocket) => {
  await deliver(socket, 'webrtc:existing-participants', { participants: [{ socketId: 'peer-b', userId: 'u-b', username: 'bob', media: { audio: true, video: true } }] });
  await waitFor(() => expect(socket.emitted('webrtc:offer')).toHaveLength(1));
  return FakePeerConnection.instances[0];
};
/** Someone joins after this person: they offer (with audio and video), this side answers. */
const answerOffer = async (socket: FakeSocket, ...kinds: ('audio' | 'video')[]) => {
  await deliver(socket, 'webrtc:peer-joined', { socketId: 'peer-c', userId: 'u-c', username: 'cleo', media: { audio: true, video: true } });
  await deliver(socket, 'webrtc:offer', { from: 'peer-c', channelId: CHANNEL, offer: offer(...kinds) });
  await waitFor(() => expect(socket.emitted('webrtc:answer')).toHaveLength(1));
  return FakePeerConnection.instances[0];
};
const noCamera = () =>
  getUserMedia.mockImplementation(async (constraints: MediaStreamConstraints) => {
    if (constraints.video) throw new DOMException('No camera', 'NotFoundError');
    return stream(mic);
  });
const lastMediaState = (socket: FakeSocket) => socket.emitted('webrtc:media-state').at(-1);

describe('receiving video without a camera', () => {
  it('with a camera, the offer carries audio and video from the tracks themselves (no extra slots)', async () => {
    const socket = await startCall();
    const pc = await joinAsOfferer(socket);
    expect(pc.addTrack).toHaveBeenCalledTimes(2);
    expect(pc.addTransceiver).not.toHaveBeenCalled();
    expect(socket.emitted('webrtc:offer')[0]).toMatchObject({ offer: { kinds: ['audio', 'video'] } });
  });

  it('without a camera, the offer still carries a two-way video slot, so the others’ video can arrive', async () => {
    noCamera();
    const socket = await startCall();
    expect(await screen.findByText(/joined with audio only/)).toBeInTheDocument();
    const pc = await joinAsOfferer(socket);
    expect(pc.addTrack).toHaveBeenCalledWith(mic, expect.anything());
    expect(pc.addTransceiver).toHaveBeenCalledWith('video', { direction: 'sendrecv', streams: [expect.anything()] });
    expect(socket.emitted('webrtc:offer')[0]).toMatchObject({ offer: { kinds: ['audio', 'video'] } });
  });

  it('without a camera, answering an offer makes the video slot two-way (labelled with this person’s stream)', async () => {
    noCamera();
    const pc = await answerOffer(await startCall(), 'audio', 'video');
    expect(pc.answered).toEqual(['audio:sendrecv', 'video:sendrecv']);
    expect(pc.sender('video').setStreams).toHaveBeenCalledTimes(1);
  });

  it('with a camera, answering leaves the camera’s own slots as they are', async () => {
    const pc = await answerOffer(await startCall(), 'audio', 'video');
    expect(pc.answered).toEqual(['audio:sendrecv', 'video:sendrecv']);
    expect(pc.transceivers).toHaveLength(2);
    expect(pc.sender('video').track).toBe(camera);
  });

  it('with the camera turned off in the lobby, the camera track is still offered (disabled), so video flows both ways', async () => {
    const socket = new FakeSocket();
    render(
      <CallOverlay channelId={CHANNEL} callType="video" socket={socket as unknown as Socket} onEndCall={vi.fn()} workspaceId="ws-1" initialMedia={{ audio: true, video: false }} />
    );
    await waitFor(() => expect(socket.emitted('webrtc:join')).toEqual([{ channelId: CHANNEL, media: { audio: true, video: false } }]));
    const pc = await joinAsOfferer(socket);
    expect(camera.enabled).toBe(false);
    expect(pc.addTrack).toHaveBeenCalledWith(camera, expect.anything());
  });

  it('with no camera or microphone at all, joins to watch and listen, and still offers audio and video', async () => {
    getUserMedia.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    const socket = await startCall();
    expect(await screen.findByText(/You joined to watch and listen only/)).toBeInTheDocument();
    expect(socket.emitted('webrtc:join')).toEqual([{ channelId: CHANNEL, media: { audio: false, video: false } }]);
    const pc = await joinAsOfferer(socket);
    expect(pc.addTrack).not.toHaveBeenCalled();
    expect(pc.addTransceiver.mock.calls.map(([kind]) => kind)).toEqual(['audio', 'video']);
  });

  it('an audio call offers audio only — no video slot', async () => {
    const pc = await joinAsOfferer(await startCall('audio'));
    expect(pc.addTransceiver).not.toHaveBeenCalled();
    expect(pc.transceivers.map((t) => t.receiver.track.kind)).toEqual(['audio']);
  });

  it('shows a participant whose video track arrives without a stream label, together with their audio', async () => {
    const socket = await startCall();
    const pc = await joinAsOfferer(socket);
    const remote = stream(makeTrack('audio'));
    const video = makeTrack('video', 'unlabelled');
    await act(async () => {
      pc.ontrack?.({ streams: [remote], track: remote.getAudioTracks()[0] });
      pc.ontrack?.({ streams: [], track: video });
    });
    expect(remote.getVideoTracks()).toEqual([video]);
    expect(document.querySelector('[data-tile="bob"] video')).toBeTruthy();
  });
});

describe('screen sharing', () => {
  const screenVideo = () => makeTrack('video', 'screen');

  it('someone without a camera can share: the screen goes out on the video slot, and nothing when they stop', async () => {
    noCamera();
    const shared = screenVideo();
    getDisplayMedia = vi.fn(async () => stream(shared));
    setMediaDevices();
    const socket = await startCall();
    const pc = await joinAsOfferer(socket);
    const videoSender = pc.transceivers.find((t) => t.receiver.track.kind === 'video')!.sender;

    await click('Share your screen');
    expect(videoSender.replaceTrack).toHaveBeenLastCalledWith(shared);
    expect(lastMediaState(socket)).toEqual({ channelId: CHANNEL, audio: true, video: true, screen: true, screenAudio: false });

    await click('Stop sharing your screen');
    expect(videoSender.replaceTrack).toHaveBeenLastCalledWith(null);
    expect(lastMediaState(socket)).toEqual({ channelId: CHANNEL, audio: true, video: false, screen: false, screenAudio: false });
  });

  it('a late joiner gets the screen being shared from the start', async () => {
    const shared = screenVideo();
    getDisplayMedia = vi.fn(async () => stream(shared));
    setMediaDevices();
    const socket = await startCall();
    await deliver(socket, 'webrtc:existing-participants', { participants: [] });
    await click('Share your screen');
    const pc = await answerOffer(socket, 'audio', 'video');
    expect(pc.addTrack).toHaveBeenCalledWith(shared, expect.anything());
    expect(pc.sender('video').track).toBe(shared);
  });

  it('asks for the screen with its sound, mixes that sound with the microphone, and says so', async () => {
    const shared = screenVideo();
    const sound = makeTrack('audio', 'tab sound');
    getDisplayMedia = vi.fn(async () => stream(shared, sound));
    setMediaDevices();
    const socket = await startCall();
    const pc = await joinAsOfferer(socket);

    await click('Share your screen');
    expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ video: true, audio: true }));
    // One audio track goes out: the mix. The microphone is not sent a second time.
    expect(pc.sender('audio').replaceTrack).toHaveBeenLastCalledWith(mixed.track);
    expect(pc.transceivers.filter((t) => t.receiver.track.kind === 'audio')).toHaveLength(1);
    expect(FakeAudioContext.sources).toContainEqual([sound]);
    expect(FakeAudioContext.sources).toContainEqual([mic]);
    expect(lastMediaState(socket)).toEqual({ channelId: CHANNEL, audio: true, video: true, screen: true, screenAudio: true });
    expect(screen.queryByText(SCREEN_SOUND_UNAVAILABLE)).toBeNull();
    expect(screen.getByRole('img', { name: 'with sound' })).toBeInTheDocument();

    // Muting silences the microphone only (the screen's sound goes on).
    await click('Mute microphone');
    expect(mic.enabled).toBe(false);
    expect(pc.sender('audio').track).toBe(mixed.track);

    // Stopping goes back to the microphone alone.
    await click('Stop sharing your screen');
    expect(pc.sender('audio').replaceTrack).toHaveBeenLastCalledWith(mic);
    expect(mixed.track.stop).toHaveBeenCalled();
    expect(sound.stop).toHaveBeenCalled();
  });

  it('when only the sound ends, the microphone is sent alone again and the picture stays shared', async () => {
    const sound = makeTrack('audio', 'tab sound');
    getDisplayMedia = vi.fn(async () => stream(screenVideo(), sound));
    setMediaDevices();
    const socket = await startCall();
    const pc = await joinAsOfferer(socket);
    await click('Share your screen');

    await act(async () => sound.fail());
    expect(pc.sender('audio').replaceTrack).toHaveBeenLastCalledWith(mic);
    expect(lastMediaState(socket)).toMatchObject({ screen: true, screenAudio: false });
    expect(screen.getByText(/sound is no longer shared/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop sharing your screen' })).toBeInTheDocument();
  });

  it('if the browser won’t start the audio engine, the microphone goes out alone and the presenter is told', async () => {
    FakeAudioContext.startState = 'suspended';
    getDisplayMedia = vi.fn(async () => stream(screenVideo(), makeTrack('audio', 'tab sound')));
    setMediaDevices();
    const socket = await startCall();
    const pc = await joinAsOfferer(socket);
    await click('Share your screen');
    await waitFor(() => expect(pc.sender('audio').track).toBe(mic));
    expect(screen.getByText(/its sound couldn’t be shared/)).toBeInTheDocument();
    expect(lastMediaState(socket)).toMatchObject({ screen: true, screenAudio: false });
    expect(mixed.track.stop).toHaveBeenCalled();
  });

  it('a double click opens one picker, not two', async () => {
    let finish!: (s: MediaStream) => void;
    getDisplayMedia = vi.fn(() => new Promise<MediaStream>((resolve) => { finish = resolve; }));
    setMediaDevices();
    await startCall();
    await click('Share your screen');
    await click('Share your screen');
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    await act(async () => finish(stream(screenVideo())));
    expect(screen.getByRole('button', { name: 'Stop sharing your screen' })).toBeInTheDocument();
  });

  it('a screen shared without sound says how to include it', async () => {
    getDisplayMedia = vi.fn(async () => stream(screenVideo()));
    setMediaDevices();
    await startCall();
    await click('Share your screen');
    expect(screen.getByText(SCREEN_SOUND_UNAVAILABLE)).toBeInTheDocument();
  });

  it('closing the picker says nothing; a real failure is explained', async () => {
    getDisplayMedia = vi.fn().mockRejectedValueOnce(new DOMException('Permission denied', 'NotAllowedError'));
    setMediaDevices();
    await startCall();
    await click('Share your screen');
    expect(screen.queryByRole('button', { name: 'Stop sharing your screen' })).toBeNull();
    expect(screen.queryByText(/couldn’t|blocking|isn’t available|Try again/)).toBeNull();

    getDisplayMedia.mockRejectedValueOnce(new DOMException('Permission denied by system', 'NotAllowedError'));
    await click('Share your screen');
    expect(screen.getByText(/privacy settings are blocking screen sharing/)).toBeInTheDocument();

    getDisplayMedia.mockRejectedValueOnce(new DOMException('Could not start video source', 'NotReadableError'));
    await click('Share your screen');
    expect(screen.getByText(/couldn’t be captured/)).toBeInTheDocument();
  });

  it('a browser that cannot share a screen (phones, tablets) shows the control as unavailable and says why', async () => {
    getDisplayMedia = undefined;
    setMediaDevices();
    await startCall();
    expect(screen.queryByRole('button', { name: 'Share your screen' })).toBeNull();
    const unavailable = screen.getByRole('button', { name: 'Screen sharing isn’t available in this browser' });
    expect(unavailable).toHaveAttribute('aria-disabled', 'true');
    await click('Screen sharing isn’t available in this browser');
    expect(screen.getByText(SCREEN_SHARE_UNAVAILABLE)).toBeInTheDocument();
  });

  it('a browser that turns out not to support it switches the control to unavailable', async () => {
    getDisplayMedia = vi.fn().mockRejectedValueOnce(new DOMException('Not supported', 'NotSupportedError'));
    setMediaDevices();
    await startCall();
    await click('Share your screen');
    expect(screen.getByText(SCREEN_SHARE_UNAVAILABLE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Screen sharing isn’t available in this browser' })).toBeInTheDocument();
  });
});

describe('changes while a new participant’s offer is being applied', () => {
  /** Delivers cleo's offer and holds it half-applied; returns a function that finishes applying it. */
  const holdOffer = async (socket: FakeSocket) => {
    let release!: () => void;
    FakePeerConnection.gate = new Promise((resolve) => {
      release = resolve;
    });
    await deliver(socket, 'webrtc:peer-joined', { socketId: 'peer-c', userId: 'u-c', username: 'cleo', media: { audio: true, video: true } });
    await deliver(socket, 'webrtc:offer', { from: 'peer-c', channelId: CHANNEL, offer: offer('audio', 'video') });
    expect(socket.emitted('webrtc:answer')).toHaveLength(0);
    return async () => {
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => expect(socket.emitted('webrtc:answer')).toHaveLength(1));
      return FakePeerConnection.instances[0];
    };
  };
  const videoSender = (pc: FakePeerConnection) => pc.transceivers.find((t) => t.receiver.track.kind === 'video')!.sender;

  it('a screen shared meanwhile (by someone without a camera) reaches the new participant', async () => {
    noCamera();
    const shared = makeTrack('video', 'screen');
    getDisplayMedia = vi.fn(async () => stream(shared));
    setMediaDevices();
    const socket = await startCall();
    const finish = await holdOffer(socket);
    await click('Share your screen');
    const pc = await finish();
    expect(pc.answered).toEqual(['audio:sendrecv', 'video:sendrecv']);
    expect(videoSender(pc).track).toBe(shared);
  });

  it('a camera turned on meanwhile (by someone who joined without one) reaches the new participant', async () => {
    noCamera();
    const socket = await startCall();
    const finish = await holdOffer(socket);
    const plugged = makeTrack('video', 'new camera');
    getUserMedia.mockReset().mockResolvedValueOnce(stream(plugged));
    await click('Turn camera on');
    const pc = await finish();
    expect(videoSender(pc).track).toBe(plugged);
    expect(lastMediaState(socket)).toMatchObject({ video: true });
  });

  it('a microphone found meanwhile (by someone who joined to listen only) reaches the new participant', async () => {
    getUserMedia.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    const socket = await startCall();
    const finish = await holdOffer(socket);
    const found = makeTrack('audio', 'microphone allowed now');
    getUserMedia.mockReset().mockResolvedValueOnce(stream(found));
    await click('Unmute microphone');
    const pc = await finish();
    expect(pc.transceivers.find((t) => t.receiver.track.kind === 'audio')!.sender.track).toBe(found);
  });

  it('nothing is sent on a slot when there is still nothing to send', async () => {
    noCamera();
    const socket = await startCall();
    const finish = await holdOffer(socket);
    const pc = await finish();
    expect(videoSender(pc).track).toBeNull();
    expect(videoSender(pc).replaceTrack).not.toHaveBeenCalled();
  });
});

describe('audio level meters', () => {
  it('are disconnected when a participant leaves (no audio processing left running)', async () => {
    const socket = await startCall();
    const pc = await joinAsOfferer(socket);
    const theirAudio = makeTrack('audio', 'bob microphone');
    await act(async () => {
      pc.ontrack?.({ streams: [stream(theirAudio)], track: theirAudio });
    });
    const meter = FakeAudioContext.nodes.find((n) => n.tracks.includes(theirAudio))!;
    expect(meter.disconnect).not.toHaveBeenCalled();
    await deliver(socket, 'webrtc:peer-left', { socketId: 'peer-b' });
    expect(meter.disconnect).toHaveBeenCalled();
  });

  it('a replaced microphone’s meter is disconnected', async () => {
    const socket = await startCall();
    await joinAsOfferer(socket);
    const firstMeter = FakeAudioContext.nodes.find((n) => n.tracks.includes(mic))!;
    await act(async () => mic.fail());
    getUserMedia.mockResolvedValueOnce(stream(makeTrack('audio', 'microphone again')));
    await click('Unmute microphone');
    expect(firstMeter.disconnect).toHaveBeenCalled();
  });
});

describe('media devices that fail mid-call', () => {
  it('a camera that stops shows as off, and turning it back on asks for a camera again and sends it', async () => {
    const socket = await startCall();
    const pc = await joinAsOfferer(socket);
    await act(async () => camera.fail());
    expect(screen.getByText(/Your camera stopped working/)).toBeInTheDocument();
    expect(pc.sender('video').replaceTrack).toHaveBeenLastCalledWith(null);
    expect(lastMediaState(socket)).toMatchObject({ video: false });

    const replacement = makeTrack('video', 'camera again');
    getUserMedia.mockResolvedValueOnce(stream(replacement));
    await click('Turn camera on');
    expect(getUserMedia).toHaveBeenLastCalledWith({ video: true });
    expect(pc.sender('video').replaceTrack).toHaveBeenLastCalledWith(replacement);
    expect(lastMediaState(socket)).toMatchObject({ video: true });
    expect(screen.getByRole('button', { name: 'Turn camera off' })).toBeInTheDocument();
  });

  it('a microphone that stops is shown muted, and unmuting asks for one again', async () => {
    const socket = await startCall('audio');
    const pc = await joinAsOfferer(socket);
    await act(async () => mic.fail());
    expect(screen.getByText(/Your microphone stopped working/)).toBeInTheDocument();
    expect(lastMediaState(socket)).toMatchObject({ audio: false });

    const replacement = makeTrack('audio', 'microphone again');
    getUserMedia.mockResolvedValueOnce(stream(replacement));
    await click('Unmute microphone');
    expect(pc.sender('audio').replaceTrack).toHaveBeenLastCalledWith(replacement);
    expect(lastMediaState(socket)).toMatchObject({ audio: true });
  });

  it('someone who joined without a camera can turn one on later (plugged in, or allowed since)', async () => {
    noCamera();
    const socket = await startCall();
    const pc = await joinAsOfferer(socket);
    const plugged = makeTrack('video', 'new camera');
    getUserMedia.mockReset().mockResolvedValueOnce(stream(plugged));
    await click('Turn camera on');
    const videoSender = pc.transceivers.find((t) => t.receiver.track.kind === 'video')!.sender;
    expect(videoSender.replaceTrack).toHaveBeenLastCalledWith(plugged);
    expect(lastMediaState(socket)).toMatchObject({ video: true });
  });

  it('a camera that still can’t be used is explained and stays off', async () => {
    noCamera();
    const socket = await startCall();
    await joinAsOfferer(socket);
    await click('Turn camera on');
    expect(screen.getByText(/That camera could not be used/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn camera on' })).toBeInTheDocument();
  });
});
