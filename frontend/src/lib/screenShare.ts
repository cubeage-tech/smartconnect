/**
 * Screen sharing in calls: what this browser can do, asking for the screen
 * (with its sound where possible), what to tell the person when it fails, and
 * mixing the screen's sound with their microphone.
 */

/**
 * Whether this browser can share a screen at all. Desktop Chrome, Edge,
 * Firefox and Safari can; browsers on phones and tablets (iOS, iPadOS,
 * Android) don't offer screen capture to web pages.
 */
export const canShareScreen = (): boolean =>
  typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';

export const SCREEN_SHARE_UNAVAILABLE =
  'Screen sharing isn’t available in this browser. Phones and tablets can’t share their screen from a browser — to present, join from a computer.';

export const SCREEN_SOUND_UNAVAILABLE =
  'Your screen is shared without sound. To include sound, share a browser tab in Chrome or Edge with tab audio turned on (Safari and Firefox can’t share sound).';

const errorName = (err: unknown) => (err as { name?: string } | null)?.name ?? '';
const errorText = (err: unknown) => String((err as { message?: string } | null)?.message ?? '');

/** The browser can't capture a screen (rather than the person cancelling or something going wrong). */
export const isScreenShareUnsupported = (err: unknown) => errorName(err) === 'NotSupportedError' || err instanceof TypeError;

/**
 * What to tell the person when sharing didn't start — or null when they
 * simply closed the picker, which needs no message.
 */
export const describeScreenShareError = (err: unknown): string | null => {
  switch (errorName(err)) {
    case 'NotAllowedError':
      // Chrome reports the operating system blocking capture as "Permission denied by system";
      // any other refusal is the person cancelling the picker.
      return /system/i.test(errorText(err))
        ? 'Your computer’s privacy settings are blocking screen sharing for this browser. On a Mac, allow the browser under System Settings → Privacy & Security → Screen Recording, then restart it.'
        : null;
    case 'NotReadableError':
      return 'Your screen couldn’t be captured. Another app may be using it — close that app and try again.';
    case 'NotFoundError':
      return 'There’s no screen, window or tab available to share.';
    case 'NotSupportedError':
      return SCREEN_SHARE_UNAVAILABLE;
    case 'InvalidStateError':
      return 'Screen sharing couldn’t start. Click “Share your screen” again.';
    default:
      if (err instanceof TypeError) return SCREEN_SHARE_UNAVAILABLE;
      return 'Screen sharing couldn’t start. Try again.';
  }
};

/**
 * Asks for a screen, window or tab, with its sound where the browser and the
 * chosen source allow it (Chrome and Edge: a tab, or the entire screen on
 * Windows and ChromeOS). Elsewhere the result simply has no audio track.
 */
export const requestDisplayMedia = async (): Promise<MediaStream> => {
  const media = navigator.mediaDevices;
  try {
    // `systemAudio` is a Chrome hint (offer "share system audio" for an entire screen); others ignore it.
    return await media.getDisplayMedia({ video: true, audio: true, systemAudio: 'include' } as DisplayMediaStreamOptions);
  } catch (err) {
    // A browser that rejects the audio request outright (before showing a picker): ask for the picture alone.
    if (err instanceof TypeError) return media.getDisplayMedia({ video: true });
    throw err;
  }
};

export interface AudioMixer {
  /** One track carrying the screen's sound and the microphone together. */
  track: MediaStreamTrack;
  /** Swap the microphone mixed in (a new device, one that came back, or none). */
  setMicrophone: (track: MediaStreamTrack | null) => void;
  /** Whether the browser actually started the audio engine (if not, the mix is silent — microphone included). */
  ready: Promise<boolean>;
  close: () => void;
}

/**
 * Mixes the shared screen's sound with the microphone into the one audio
 * track the call already sends, so no renegotiation is needed and the
 * microphone is never sent twice. Muting the microphone (disabling its track)
 * silences only the microphone part. Returns null when Web Audio is
 * unavailable.
 */
export const createAudioMixer = (screenAudio: MediaStreamTrack, microphone: MediaStreamTrack | null): AudioMixer | null => {
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return null;
  let context: AudioContext | null = null;
  try {
    context = new Context();
    const ctx = context;
    const destination = ctx.createMediaStreamDestination();
    const screenSource = ctx.createMediaStreamSource(new MediaStream([screenAudio]));
    screenSource.connect(destination);
    let micSource: MediaStreamAudioSourceNode | null = null;
    const setMicrophone = (track: MediaStreamTrack | null) => {
      micSource?.disconnect();
      micSource = null;
      if (!track) return;
      micSource = ctx.createMediaStreamSource(new MediaStream([track]));
      micSource.connect(destination);
    };
    setMicrophone(microphone);
    // Started from a click (Share your screen), so resuming is normally allowed.
    const ready = ctx.state === 'running' ? Promise.resolve(true) : ctx.resume().then(() => ctx.state === 'running', () => false);
    const [track] = destination.stream.getAudioTracks();
    if (!track) throw new Error('no mixed track');
    return {
      track,
      setMicrophone,
      ready,
      close: () => {
        micSource?.disconnect();
        screenSource.disconnect();
        track.stop();
        void ctx.close().catch(() => undefined);
      },
    };
  } catch (err) {
    console.warn('Screen sound could not be mixed:', err);
    void context?.close().catch(() => undefined);
    return null;
  }
};
