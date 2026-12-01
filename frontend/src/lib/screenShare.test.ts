import { afterEach, describe, expect, it, vi } from 'vitest';
import { canShareScreen, describeScreenShareError, isScreenShareUnsupported, requestDisplayMedia, SCREEN_SHARE_UNAVAILABLE } from './screenShare';

const setMediaDevices = (value: unknown) => Object.defineProperty(navigator, 'mediaDevices', { value, configurable: true });

afterEach(() => setMediaDevices(undefined));

describe('canShareScreen', () => {
  it('is true only where the browser offers screen capture (not on phones and tablets)', () => {
    setMediaDevices({ getUserMedia: vi.fn(), getDisplayMedia: vi.fn() });
    expect(canShareScreen()).toBe(true);
    setMediaDevices({ getUserMedia: vi.fn() }); // iOS / Android browsers
    expect(canShareScreen()).toBe(false);
    setMediaDevices(undefined); // no media devices at all (e.g. not a secure page)
    expect(canShareScreen()).toBe(false);
  });
});

describe('describeScreenShareError', () => {
  it('says nothing when the person closed the picker', () => {
    expect(describeScreenShareError(new DOMException('Permission denied', 'NotAllowedError'))).toBeNull();
  });

  it('explains the operating system blocking capture, a busy screen, no source, and unsupported browsers', () => {
    expect(describeScreenShareError(new DOMException('Permission denied by system', 'NotAllowedError'))).toMatch(/privacy settings/);
    expect(describeScreenShareError(new DOMException('Could not start video source', 'NotReadableError'))).toMatch(/couldn’t be captured/);
    expect(describeScreenShareError(new DOMException('none', 'NotFoundError'))).toMatch(/no screen, window or tab/);
    expect(describeScreenShareError(new DOMException('nope', 'NotSupportedError'))).toBe(SCREEN_SHARE_UNAVAILABLE);
    expect(describeScreenShareError(new TypeError('getDisplayMedia is not a function'))).toBe(SCREEN_SHARE_UNAVAILABLE);
    expect(describeScreenShareError(new DOMException('Error starting screen capture', 'AbortError'))).toMatch(/couldn’t start/);
  });

  it('knows which failures mean "this browser can’t share a screen"', () => {
    expect(isScreenShareUnsupported(new DOMException('nope', 'NotSupportedError'))).toBe(true);
    expect(isScreenShareUnsupported(new TypeError('x'))).toBe(true);
    expect(isScreenShareUnsupported(new DOMException('Permission denied', 'NotAllowedError'))).toBe(false);
  });
});

describe('requestDisplayMedia', () => {
  it('asks for the screen with its sound', async () => {
    const stream = {};
    const getDisplayMedia = vi.fn(async () => stream);
    setMediaDevices({ getDisplayMedia });
    expect(await requestDisplayMedia()).toBe(stream);
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true, systemAudio: 'include' });
  });

  it('asks for the picture alone where a browser rejects the sound request outright', async () => {
    const stream = {};
    const getDisplayMedia = vi.fn().mockRejectedValueOnce(new TypeError('audio not supported')).mockResolvedValueOnce(stream);
    setMediaDevices({ getDisplayMedia });
    expect(await requestDisplayMedia()).toBe(stream);
    expect(getDisplayMedia).toHaveBeenLastCalledWith({ video: true });
  });

  it('passes on a cancel or failure (not retried)', async () => {
    const getDisplayMedia = vi.fn().mockRejectedValue(new DOMException('Permission denied', 'NotAllowedError'));
    setMediaDevices({ getDisplayMedia });
    await expect(requestDisplayMedia()).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
  });
});
