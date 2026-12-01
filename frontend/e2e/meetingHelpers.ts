import { APIRequestContext, Browser, expect, Locator, Page } from './fixtures';
import { acceptInvitationTo, apiAs, createWorkspace, E2EUser, newUser, signUp, tokenOf, trackPageErrors } from './helpers';

/**
 * Multi-person video meetings in real Chromium (fake camera and microphone,
 * and a fake "Entire screen" — with sound when asked for — picked
 * automatically when someone shares). Each person is a separate browser
 * context, signed in as their own account.
 */

/** Chromium flags for meeting specs: fake devices, auto-picked screen, and sound that plays without a click. */
export const MEETING_BROWSER_ARGS = [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--auto-select-desktop-capture-source=Entire screen',
  '--autoplay-policy=no-user-gesture-required',
];

/** Page scripts (addInitScript) that change what this browser's devices can do. */
export const DEVICE = {
  /** No camera attached: video requests fail; the microphone works. */
  noCamera: () => {
    const media = navigator.mediaDevices;
    const original = media.getUserMedia.bind(media);
    media.getUserMedia = (c) => ((c as MediaStreamConstraints | undefined)?.video ? Promise.reject(new DOMException('Requested device not found', 'NotFoundError')) : original(c));
  },
  /** Camera permission denied: video requests are refused; the microphone works. */
  cameraDenied: () => {
    const media = navigator.mediaDevices;
    const original = media.getUserMedia.bind(media);
    media.getUserMedia = (c) => ((c as MediaStreamConstraints | undefined)?.video ? Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) : original(c));
  },
  /** Camera and microphone both refused. */
  noMedia: () => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  },
  /** A phone or tablet browser: no screen capture offered to web pages. */
  noScreenCapture: () => {
    delete (MediaDevices.prototype as Partial<MediaDevices>).getDisplayMedia;
  },
  /**
   * Screen capture controlled from the test: `window.__screen = 'no-sound'`
   * shares the picture only (like a window on a Mac); `{ fail: [name, message] }`
   * makes the next share fail that way (e.g. the person closing the picker).
   */
  controllableScreenCapture: () => {
    const original = MediaDevices.prototype.getDisplayMedia;
    MediaDevices.prototype.getDisplayMedia = function (options?: DisplayMediaStreamOptions) {
      const mode = (window as unknown as { __screen?: string | { fail: [string, string] } }).__screen;
      if (mode && typeof mode === 'object') {
        (window as unknown as { __screen?: unknown }).__screen = undefined;
        return Promise.reject(new DOMException(mode.fail[1], mode.fail[0]));
      }
      return original.call(this, mode === 'no-sound' ? { ...options, audio: false } : options);
    };
  },
} satisfies Record<string, () => void>;

export interface Person {
  label: string;
  viewport?: { width: number; height: number };
  /** A phone or tablet (touch, mobile viewport). */
  touch?: boolean;
  devices?: (() => void)[];
}

const userIdOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).id as string;

/**
 * Signs everyone up, puts them in one workspace (the first person owns it)
 * and schedules a video meeting with all of them. Nobody has joined yet.
 */
export const setUpMeeting = async (browser: Browser, request: APIRequestContext, people: Person[]) => {
  const pages: Page[] = [];
  const users: E2EUser[] = [];
  const errors: string[] = [];
  for (const person of people) {
    const context = await browser.newContext({ viewport: person.viewport ?? { width: 1440, height: 900 }, hasTouch: !!person.touch, isMobile: !!person.touch });
    const page = await context.newPage();
    for (const script of person.devices ?? []) await page.addInitScript(script);
    errors.push(...trackPageErrors(page));
    pages.push(page);
    users.push(newUser(person.label));
  }
  await signUp(pages[0], users[0]);
  const workspaceId = await createWorkspace(pages[0], `Meet ${users[0].username}`);
  const ownerToken = await tokenOf(pages[0]);
  const participantIds: string[] = [];
  for (let i = 1; i < people.length; i++) {
    await signUp(pages[i], users[i]);
    const token = await tokenOf(pages[i]);
    participantIds.push(userIdOf(token));
    expect((await apiAs(request, ownerToken).post(`/api/workspaces/${workspaceId}/members`, { userId: userIdOf(token) })).status()).toBe(201);
    await acceptInvitationTo(request, token, workspaceId);
  }
  const title = `Meeting ${Date.now()}`;
  const startsAt = new Date(Date.now() + 2 * 60_000);
  const created = await apiAs(request, ownerToken).post(`/api/workspaces/${workspaceId}/meetings`, {
    title,
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
    timezone: 'Asia/Kolkata',
    type: 'video',
    participantIds,
  });
  expect(created.status(), await created.text()).toBe(201);
  const body = await created.json();
  const meetingId: string = body.id ?? body.meeting?.id;

  const room = (page: Page) => page.getByRole('dialog', { name: `Meeting · ${title}` });
  const lobby = (page: Page) => page.getByRole('dialog', { name: `Video meeting · ${title}` });
  /** Opens the meeting and joins from the lobby (optionally with the camera turned off there, or without a microphone). */
  const join = async (page: Page, how: 'default' | 'camera-off' | 'without-microphone' = 'default') => {
    await page.goto(`/${workspaceId}/meetings/${meetingId}`);
    await page.getByRole('button', { name: 'Join meeting' }).click();
    if (how === 'camera-off') await lobby(page).getByRole('button', { name: 'Turn camera off' }).click();
    if (how === 'without-microphone') await lobby(page).getByRole('button', { name: 'Join without microphone' }).click();
    else await lobby(page).getByRole('button', { name: 'Join meeting' }).click();
    await expect(room(page)).toBeVisible();
  };
  /** Someone's tile on `page` (their own tile is "name (You)"). */
  const tile = (page: Page, username: string) => room(page).locator(`[data-tile="${username}"]`);
  return { pages, users, errors, room, lobby, join, tile, title };
};

/** What a tile's <video> is doing: frames arriving and advancing, its size, and whether it is shown. */
export const videoOf = (tile: Locator) =>
  tile.locator('video').evaluate(async (video: HTMLVideoElement) => {
    const before = video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    const time = video.currentTime;
    await new Promise((resolve) => setTimeout(resolve, 700));
    const after = video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    return {
      width: video.videoWidth,
      height: video.videoHeight,
      playing: after > before || video.currentTime > time,
      shown: getComputedStyle(video).display !== 'none',
    };
  });

/** The tile shows live video (frames arriving and moving), at least this size. */
export const expectLiveVideo = async (tile: Locator, minWidth = 1) =>
  expect
    .poll(
      async () => {
        const video = await videoOf(tile);
        return video.shown && video.playing && video.width >= minWidth;
      },
      { timeout: 30_000, intervals: [500] }
    )
    .toBe(true);

/**
 * How loud the sound coming from someone's tile is, 0–255 (peak over ~1.5 s,
 * across all frequencies) — measured from the audio this browser receives.
 */
export const soundLevel = (tile: Locator) =>
  tile.locator('video').evaluate(async (video: HTMLVideoElement) => {
    const tracks = (video.srcObject as MediaStream | null)?.getAudioTracks() ?? [];
    if (tracks.length === 0) return 0;
    const context = new AudioContext();
    await context.resume();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(new MediaStream(tracks)).connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    let peak = 0;
    for (let i = 0; i < 15; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      analyser.getByteFrequencyData(data);
      for (const value of data) peak = Math.max(peak, value);
    }
    await context.close();
    return peak;
  });

/**
 * Where a camera picture sits in its tile and how much of it is visible
 * (object-fit cover crops; a shared screen uses contain and shows it all).
 */
export const pictureOf = (tile: Locator) =>
  tile.evaluate((element) => {
    const video = element.querySelector('video') as HTMLVideoElement;
    const tileBox = element.getBoundingClientRect();
    const box = video.getBoundingClientRect();
    const fit = getComputedStyle(video).objectFit;
    const { videoWidth: vw, videoHeight: vh } = video;
    let visible = 1;
    if (vw && vh && box.width && box.height && fit === 'cover') {
      const scale = Math.max(box.width / vw, box.height / vh);
      visible = Math.min(1, box.width / (vw * scale)) * Math.min(1, box.height / (vh * scale));
    }
    return {
      fit,
      visible,
      tile: { width: tileBox.width, height: tileBox.height },
      picture: { width: box.width, height: box.height },
      video: { width: vw, height: vh },
    };
  });
