import { expect, Page, test } from './fixtures';
import { DEVICE, expectLiveVideo, MEETING_BROWSER_ARGS, pictureOf, setUpMeeting, soundLevel, videoOf } from './meetingHelpers';

/**
 * Video meetings with real Chromium WebRTC, as people actually join them:
 * without a camera, with the camera refused or turned off, with nothing at
 * all, with devices that fail mid-call, presenting with and without sound,
 * and on phones held upright and sideways.
 */
test.use({ launchOptions: { args: MEETING_BROWSER_ARGS } });
test.describe.configure({ timeout: 240_000 });

const PHONE = { width: 390, height: 844 };
const SOUND = 25; // a sound level (0–255) clearly above silence

/** Ends one of this person's own devices the way unplugging it or revoking permission does. */
const failOwnDevice = (page: Page, kind: 'audio' | 'video') =>
  page.locator('[data-tile$="(You)"] video').evaluate((video: HTMLVideoElement, kind) => {
    const stream = video.srcObject as MediaStream;
    const track = kind === 'audio' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
    track.stop();
    track.dispatchEvent(new Event('ended'));
  }, kind);

test('people without a working camera receive everyone’s video and can present to each other', async ({ browser, request }) => {
  const meeting = await setUpMeeting(browser, request, [
    { label: 'host' },
    { label: 'noCam', devices: [DEVICE.noCamera] },
    { label: 'camDenied', devices: [DEVICE.cameraDenied] },
    { label: 'camOff' },
  ]);
  const [host, noCam, camDenied, camOff] = meeting.pages;
  const [hostUser, noCamUser, deniedUser, camOffUser] = meeting.users.map((u) => u.username);
  const { tile, room, join } = meeting;

  // Each later joiner makes the offers — without a camera, too.
  await join(host);
  await join(noCam);
  await expect(room(noCam).getByText(/camera is unavailable/)).toBeVisible();
  await join(camDenied);

  // Sender with a camera, receivers without one (none attached / permission refused): they see the host.
  await expectLiveVideo(tile(noCam, hostUser));
  await expectLiveVideo(tile(camDenied, hostUser));
  // …and everyone sees that they have no camera (an initial, not a black frame).
  expect((await videoOf(tile(host, noCamUser))).shown).toBe(false);
  expect((await videoOf(tile(host, deniedUser))).shown).toBe(false);

  // Someone without a camera presents: everyone — including another person without a camera — sees the screen.
  await room(noCam).getByRole('button', { name: 'Share your screen' }).click();
  await expect(room(noCam).getByRole('button', { name: 'Stop sharing your screen' })).toBeVisible();
  for (const viewer of [host, camDenied]) {
    await expect(tile(viewer, noCamUser)).toHaveAttribute('data-variant', 'stage', { timeout: 15_000 });
    await expectLiveVideo(tile(viewer, noCamUser), 1000);
  }

  // Joining mid-presentation, with the camera turned off in the lobby: the screen and the host's camera arrive.
  await join(camOff, 'camera-off');
  await expect(tile(camOff, noCamUser)).toHaveAttribute('data-variant', 'stage', { timeout: 15_000 });
  await expectLiveVideo(tile(camOff, noCamUser), 1000);
  await expectLiveVideo(tile(camOff, hostUser));

  // Turning the camera on mid-call reaches the people without one.
  await room(camOff).getByRole('button', { name: 'Turn camera on' }).click();
  await expectLiveVideo(tile(noCam, camOffUser));
  await expectLiveVideo(tile(camDenied, camOffUser));
  // Off again: shown as off everywhere.
  await room(camOff).getByRole('button', { name: 'Turn camera off' }).click();
  await expect.poll(async () => (await videoOf(tile(noCam, camOffUser))).shown).toBe(false);

  // The presentation ends: back to an initial for the person without a camera.
  await room(noCam).getByRole('button', { name: 'Stop sharing your screen' }).click();
  await expect.poll(async () => (await videoOf(tile(host, noCamUser))).shown, { timeout: 15_000 }).toBe(false);
  await expect(room(host).locator('[data-layout]')).toHaveAttribute('data-layout', 'grid');
  // The host still sees and is seen by everyone.
  await expectLiveVideo(tile(camOff, hostUser));
  await expectLiveVideo(tile(noCam, hostUser));

  expect(meeting.errors).toEqual([]);
});

test('with no camera or microphone at all, someone can still join to see and hear the meeting', async ({ browser, request }) => {
  const meeting = await setUpMeeting(browser, request, [{ label: 'speaker' }, { label: 'listener', devices: [DEVICE.noMedia] }]);
  const [speaker, listener] = meeting.pages;
  const [speakerUser, listenerUser] = meeting.users.map((u) => u.username);
  const { tile, room, lobby, join } = meeting;

  await join(speaker);
  await listener.goto(speaker.url());
  await listener.getByRole('button', { name: 'Join meeting' }).click();
  await expect(lobby(listener).getByRole('alert')).toBeVisible();
  await expect(lobby(listener).getByRole('button', { name: 'Join meeting' })).toBeDisabled();
  await join(listener, 'without-microphone');
  await expect(room(listener).getByText(/You joined to watch and listen only/)).toBeVisible();

  // Sending nothing, receiving everything: the speaker's camera and microphone.
  await expectLiveVideo(tile(listener, speakerUser));
  await expect.poll(() => soundLevel(tile(listener, speakerUser)), { timeout: 20_000 }).toBeGreaterThan(SOUND);
  // The others see them as muted, with no camera.
  await expect(tile(speaker, listenerUser).getByLabel('Muted')).toBeVisible();
  expect((await videoOf(tile(speaker, listenerUser))).shown).toBe(false);
  // Trying the microphone again explains why it still can't be used.
  await room(listener).getByRole('button', { name: 'Unmute microphone' }).click();
  await expect(room(listener).getByText(/That microphone could not be used/)).toBeVisible();
  expect(meeting.errors).toEqual([]);
});

test('a camera or microphone that stops mid-call is shown as off, and comes back when turned on again', async ({ browser, request }) => {
  const meeting = await setUpMeeting(browser, request, [{ label: 'flaky' }, { label: 'watcher' }]);
  const [flaky, watcher] = meeting.pages;
  const [flakyUser] = meeting.users.map((u) => u.username);
  const { tile, room, join } = meeting;
  await join(flaky);
  await join(watcher);
  await expectLiveVideo(tile(watcher, flakyUser));

  // The camera goes away (unplugged, permission revoked).
  await failOwnDevice(flaky, 'video');
  await expect(room(flaky).getByText(/Your camera stopped working/)).toBeVisible();
  await expect.poll(async () => (await videoOf(tile(watcher, flakyUser))).shown).toBe(false);
  // Turned back on: a camera is asked for again, and the others see it.
  await room(flaky).getByRole('button', { name: 'Turn camera on' }).click();
  await expect(room(flaky).getByRole('button', { name: 'Turn camera off' })).toBeVisible();
  await expectLiveVideo(tile(watcher, flakyUser));
  await expectLiveVideo(tile(flaky, `${flakyUser} (You)`));

  // The same for the microphone.
  await expect.poll(() => soundLevel(tile(watcher, flakyUser)), { timeout: 20_000 }).toBeGreaterThan(SOUND);
  await failOwnDevice(flaky, 'audio');
  await expect(room(flaky).getByText(/Your microphone stopped working/)).toBeVisible();
  await expect(tile(watcher, flakyUser).getByLabel('Muted')).toBeVisible();
  await room(flaky).getByRole('button', { name: 'Unmute microphone' }).click();
  await expect(tile(watcher, flakyUser).getByLabel('Muted')).toHaveCount(0);
  await expect.poll(() => soundLevel(tile(watcher, flakyUser)), { timeout: 20_000 }).toBeGreaterThan(SOUND);
  expect(meeting.errors).toEqual([]);
});

test('a presented screen’s sound reaches every viewer, stops with it, and its absence is explained', async ({ browser, request }) => {
  const meeting = await setUpMeeting(browser, request, [{ label: 'presenter', devices: [DEVICE.controllableScreenCapture] }, { label: 'viewerOne' }, { label: 'viewerTwo' }]);
  const [presenter, one, two] = meeting.pages;
  const [presenterUser] = meeting.users.map((u) => u.username);
  const { tile, room, join } = meeting;
  for (const page of meeting.pages) await join(page);
  await expectLiveVideo(tile(one, presenterUser));

  // The presenter's microphone is muted, so any sound the viewers get is the screen's.
  await room(presenter).getByRole('button', { name: 'Mute microphone' }).click();
  await expect(tile(one, presenterUser).getByLabel('Muted')).toBeVisible();
  await expect.poll(() => soundLevel(tile(one, presenterUser))).toBeLessThan(5);

  // Presenting with sound.
  await room(presenter).getByRole('button', { name: 'Share your screen' }).click();
  await expect(tile(presenter, `${presenterUser} (You)`).getByRole('img', { name: 'with sound' })).toBeVisible();
  for (const viewer of [one, two]) {
    await expect(tile(viewer, presenterUser).getByRole('img', { name: 'with sound' })).toBeVisible({ timeout: 15_000 });
    await expectLiveVideo(tile(viewer, presenterUser), 1000);
    await expect.poll(() => soundLevel(tile(viewer, presenterUser)), { timeout: 20_000 }).toBeGreaterThan(SOUND);
  }
  // Still muted for the others (the microphone part), while the screen's sound plays.
  await expect(tile(one, presenterUser).getByLabel('Muted')).toBeVisible();

  // The sound ends on its own; the picture goes on.
  await failOwnDevice(presenter, 'audio'); // the self-view shows the shared screen, sound included
  await expect(room(presenter).getByText(/sound is no longer shared/)).toBeVisible();
  await expect(tile(one, presenterUser).getByRole('img', { name: 'with sound' })).toHaveCount(0);
  await expect(tile(one, presenterUser).getByText('Presenting')).toBeVisible();
  await expect.poll(() => soundLevel(tile(one, presenterUser)), { timeout: 20_000 }).toBeLessThan(5);
  await expectLiveVideo(tile(two, presenterUser), 1000);
  await room(presenter).getByRole('button', { name: 'Stop sharing your screen' }).click();

  // A source without sound (like a window on a Mac): shared without, and the presenter is told how to include it.
  await presenter.evaluate(() => {
    (window as unknown as { __screen: string }).__screen = 'no-sound';
  });
  await room(presenter).getByRole('button', { name: 'Share your screen' }).click();
  await expect(room(presenter).getByText(/shared without sound/)).toBeVisible();
  await expect(tile(two, presenterUser).getByText('Presenting')).toBeVisible({ timeout: 15_000 });
  await expect(tile(two, presenterUser).getByRole('img', { name: 'with sound' })).toHaveCount(0);
  await expect.poll(() => soundLevel(tile(two, presenterUser))).toBeLessThan(5);

  // After presenting, the microphone works as before.
  await room(presenter).getByRole('button', { name: 'Stop sharing your screen' }).click();
  await room(presenter).getByRole('button', { name: 'Unmute microphone' }).click();
  await expect.poll(() => soundLevel(tile(one, presenterUser)), { timeout: 20_000 }).toBeGreaterThan(SOUND);
  expect(meeting.errors).toEqual([]);
});

test('screen sharing on phones is shown as unavailable, and failures on computers are explained (not cancels)', async ({ browser, request }) => {
  const meeting = await setUpMeeting(browser, request, [
    { label: 'desk', devices: [DEVICE.controllableScreenCapture] },
    { label: 'iphone', viewport: PHONE, touch: true, devices: [DEVICE.noScreenCapture] },
  ]);
  const [desk, phone] = meeting.pages;
  const { room, join } = meeting;
  await join(desk);
  await join(phone);

  const unavailable = room(phone).getByRole('button', { name: 'Screen sharing isn’t available in this browser' });
  await expect(unavailable).toHaveAttribute('aria-disabled', 'true');
  await expect(room(phone).getByRole('button', { name: 'Share your screen' })).toHaveCount(0);
  // aria-disabled: announced as unavailable, yet still tappable to learn why (Playwright treats it as disabled, hence force).
  await unavailable.tap({ force: true });
  await expect(room(phone).getByText(/Phones and tablets can’t share their screen/)).toBeVisible();
  // The message sits above the tiles, never over their buttons.
  const message = await room(phone).getByRole('status').filter({ hasText: 'Phones and tablets' }).boundingBox();
  for (const box of await room(phone).locator('[data-tile]').evaluateAll((tiles) => tiles.map((t) => t.getBoundingClientRect().top))) {
    expect(message!.y + message!.height).toBeLessThanOrEqual(box);
  }

  const fail = (name: string, message: string) =>
    desk.evaluate(([n, m]) => {
      (window as unknown as { __screen: unknown }).__screen = { fail: [n, m] };
    }, [name, message]);
  // Closing the picker: nothing to say.
  await fail('NotAllowedError', 'Permission denied');
  await room(desk).getByRole('button', { name: 'Share your screen' }).click();
  await desk.waitForTimeout(500);
  await expect(room(desk).getByText(/screen sharing|couldn’t be captured|couldn’t start/i)).toHaveCount(0);
  // The computer blocking capture, or a busy screen: explained.
  await fail('NotAllowedError', 'Permission denied by system');
  await room(desk).getByRole('button', { name: 'Share your screen' }).click();
  await expect(room(desk).getByText(/privacy settings are blocking screen sharing/)).toBeVisible();
  await fail('NotReadableError', 'Could not start video source');
  await room(desk).getByRole('button', { name: 'Share your screen' }).click();
  await expect(room(desk).getByText(/couldn’t be captured/)).toBeVisible();
  // And sharing still works afterwards.
  await room(desk).getByRole('button', { name: 'Share your screen' }).click();
  await expect(room(desk).getByRole('button', { name: 'Stop sharing your screen' })).toBeVisible();
  expect(meeting.errors).toEqual([]);
});

test('camera tiles keep faces in view on phones held upright and sideways, and computers keep their layout', async ({ browser, request }) => {
  const meeting = await setUpMeeting(browser, request, [{ label: 'organizer' }, { label: 'phoneUser', viewport: PHONE, touch: true }, { label: 'three' }, { label: 'four' }]);
  const [organizer, phone, desk] = meeting.pages;
  const names = meeting.users.map((u) => u.username);
  const others = [names[0], names[2], names[3]]; // everyone the phone sees
  const { tile, room, join } = meeting;
  for (const page of meeting.pages) await join(page);
  for (const name of others) await expectLiveVideo(tile(phone, name));

  const columns = (page: Page) =>
    room(page)
      .locator('[data-layout="grid"]')
      .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length);
  const noPageOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  const controlsOnScreen = (page: Page) =>
    room(page)
      .getByRole('button', { name: /microphone|camera|screen|settings|Leave meeting|End for everyone/i })
      .evaluateAll((buttons) =>
        buttons
          .filter((b) => b.closest('[data-tile]') === null)
          .map((b) => {
            const r = b.getBoundingClientRect();
            return { name: b.getAttribute('aria-label') ?? b.textContent?.trim(), inside: r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight, size: Math.min(r.width, r.height) };
          })
      );

  // Upright phone: tiles stacked, each camera mostly visible (was ~40% in tall, narrow tiles):
  // at least 60% when it fills its tile, at least 70% when it sits in a box (lib/callLayout.ts).
  await expect.poll(() => columns(phone)).toBe(1);
  for (const name of others) {
    await expect.poll(async () => (await pictureOf(tile(phone, name))).visible).toBeGreaterThanOrEqual(0.6);
  }
  expect(await noPageOverflow(phone)).toBe(true);
  for (const control of await controlsOnScreen(phone)) expect(control, JSON.stringify(control)).toMatchObject({ inside: true });

  // Sideways: tiles side by side, still mostly visible, the controls still on screen.
  await phone.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => columns(phone)).toBeGreaterThan(1);
  for (const name of others) {
    await expect.poll(async () => (await pictureOf(tile(phone, name))).visible).toBeGreaterThanOrEqual(0.6);
  }
  expect(await noPageOverflow(phone)).toBe(true);
  for (const control of await controlsOnScreen(phone)) expect(control, JSON.stringify(control)).toMatchObject({ inside: true });
  // Spotlight sideways: the strip sits beside the stage, not under it.
  await tile(phone, names[0]).getByRole('button', { name: `Maximize ${names[0]}` }).tap();
  const stage = await tile(phone, names[0]).boundingBox();
  const strip = await room(phone).getByRole('group', { name: 'Other participants' }).boundingBox();
  expect(strip!.x).toBeGreaterThan(stage!.x + stage!.width - 1);
  expect(stage!.height).toBeGreaterThan(200);
  await tile(phone, names[0]).getByRole('button', { name: 'Back to the grid' }).tap();

  // The narrowest phones: every control fits, finger-sized.
  await phone.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => columns(phone)).toBe(1);
  expect(await noPageOverflow(phone)).toBe(true);
  for (const control of await controlsOnScreen(phone)) expect(control, JSON.stringify(control)).toMatchObject({ inside: true, size: 44 });
  // …including the organizer's, with "End for everyone" as well.
  await organizer.setViewportSize({ width: 320, height: 640 });
  const organizerControls = await controlsOnScreen(organizer);
  expect(organizerControls.map((c) => c.name)).toContain('End for everyone');
  for (const control of organizerControls) expect(control, JSON.stringify(control)).toMatchObject({ inside: true });
  expect(await noPageOverflow(organizer)).toBe(true);

  // A computer: two columns for four people, cameras filling their tiles as before.
  await expect.poll(() => columns(desk)).toBe(2);
  for (const name of [names[0], names[1]]) {
    const picture = await pictureOf(tile(desk, name));
    expect(picture.picture.width).toBeCloseTo(picture.tile.width, 0);
    expect(picture.picture.height).toBeCloseTo(picture.tile.height, 0);
  }
  expect(meeting.errors).toEqual([]);
});
