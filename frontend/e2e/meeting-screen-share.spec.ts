import { expect, Locator, Page, test } from './fixtures';
import { acceptInvitationTo, apiAs, createWorkspace, newUser, signUp, tokenOf, trackPageErrors } from './helpers';

/**
 * Screen sharing in a video meeting, as the other participants see it, with
 * real Chromium WebRTC (fake camera, and a fake "Entire screen" picked
 * automatically when someone shares).
 *
 *  - Viewers are told who is presenting, and the shared screen takes the
 *    large stage on its own, with everyone else in a strip.
 *  - The screen is shown whole (letterboxed), never cropped like a camera.
 *  - Anyone can go back to the grid, maximize any tile again (button or
 *    double-click) and show the stage full screen.
 *  - On a phone the stage still shows the whole screen.
 *  - When the presenter stops, everyone is back to the grid.
 */
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--auto-select-desktop-capture-source=Entire screen'],
  },
});

const userIdOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).id as string;

/** Where a tile sits and how much of its picture is on screen (cameras fill their tile; a shared screen must not be cropped). */
const tileInfo = (tile: Locator) =>
  tile.evaluate((element) => {
    const video = element.querySelector('video') as HTMLVideoElement;
    const box = element.getBoundingClientRect();
    const fit = getComputedStyle(video).objectFit;
    const { videoWidth: vw, videoHeight: vh } = video;
    let visible = 1;
    let pictureShare = 0;
    if (vw && vh && box.width && box.height) {
      const scale = fit === 'cover' ? Math.max(box.width / vw, box.height / vh) : Math.min(box.width / vw, box.height / vh);
      visible = Math.min(1, box.width / (vw * scale)) * Math.min(1, box.height / (vh * scale));
      pictureShare = Math.min(1, (vw * scale) / box.width) * Math.min(1, (vh * scale) / box.height);
    }
    return {
      variant: element.getAttribute('data-variant'),
      width: box.width,
      height: box.height,
      frames: vw > 0 && vh > 0,
      visible,
      pictureShare,
    };
  });

test('a shared screen can be seen whole, maximized and shown full screen by the other participants', async ({ browser, request }) => {
  test.setTimeout(180_000);
  const open = async (width: number, height: number, touch = false) =>
    (await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch })).newPage();
  const [presenterPage, viewerPage, phonePage] = [await open(1440, 900), await open(1440, 900), await open(390, 844, true)];
  const errors = [presenterPage, viewerPage, phonePage].flatMap((page) => trackPageErrors(page));

  const [presenter, viewer, phone] = [newUser('shareHost'), newUser('shareView'), newUser('sharePhone')];
  await signUp(presenterPage, presenter);
  const workspaceId = await createWorkspace(presenterPage, `Share ${presenter.username}`);
  const participantIds: string[] = [];
  for (const [page, person] of [
    [viewerPage, viewer],
    [phonePage, phone],
  ] as const) {
    await signUp(page, person);
    const token = await tokenOf(page);
    participantIds.push(userIdOf(token));
    expect((await apiAs(request, await tokenOf(presenterPage)).post(`/api/workspaces/${workspaceId}/members`, { userId: userIdOf(token) })).status()).toBe(201);
    await acceptInvitationTo(request, token, workspaceId);
  }

  const title = `Design review ${Date.now()}`;
  const startsAt = new Date(Date.now() + 2 * 60_000);
  const created = await apiAs(request, await tokenOf(presenterPage)).post(`/api/workspaces/${workspaceId}/meetings`, {
    title,
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
    timezone: 'Asia/Kolkata',
    type: 'video',
    participantIds,
  });
  expect(created.status(), await created.text()).toBe(201);
  const body = await created.json();
  const meetingId = body.id ?? body.meeting?.id;

  const room = (page: Page) => page.getByRole('dialog', { name: `Meeting · ${title}` });
  const tile = (page: Page, username: string) => room(page).locator(`[data-tile="${username}"]`);
  const layout = (page: Page) => room(page).locator('[data-layout]');
  const join = async (page: Page) => {
    await page.goto(`/${workspaceId}/meetings/${meetingId}`);
    await page.getByRole('button', { name: 'Join meeting' }).click();
    await page.getByRole('dialog', { name: `Video meeting · ${title}` }).getByRole('button', { name: 'Join meeting' }).click();
    await expect(room(page)).toBeVisible();
  };
  for (const page of [presenterPage, viewerPage, phonePage]) await join(page);
  await expect.poll(async () => (await tileInfo(tile(viewerPage, presenter.username))).frames, { timeout: 30_000 }).toBe(true);
  await expect(layout(viewerPage)).toHaveAttribute('data-layout', 'grid');

  // --- The presenter shares their screen.
  await room(presenterPage).getByRole('button', { name: 'Share your screen' }).click();
  await expect(room(presenterPage).getByRole('button', { name: /Stop sharing your screen/ })).toBeVisible();

  // The viewer is told who is presenting, and the screen takes the stage on its own…
  const shared = tile(viewerPage, presenter.username);
  await expect(shared.getByText('Presenting')).toBeVisible({ timeout: 15_000 });
  await expect(layout(viewerPage)).toHaveAttribute('data-layout', 'spotlight');
  await expect(shared).toHaveAttribute('data-variant', 'stage');
  await expect(room(viewerPage).getByRole('group', { name: 'Other participants' }).locator(`[data-tile="${phone.username}"]`)).toBeVisible();
  // …whole, as large as the stage allows.
  await expect.poll(async () => (await tileInfo(shared)).frames, { timeout: 15_000 }).toBe(true);
  const onStage = await tileInfo(shared);
  expect(onStage.visible).toBe(1);
  expect(onStage.width).toBeGreaterThan(1000);
  expect(onStage.pictureShare).toBeGreaterThan(0.6);

  // With a mouse, a tile's buttons appear on hover (or keyboard focus).
  const controlsOpacity = (button: Locator) => button.evaluate((element) => getComputedStyle(element.parentElement!).opacity);
  await room(viewerPage).getByRole('button', { name: 'Leave meeting' }).hover();
  await expect.poll(() => controlsOpacity(shared.getByRole('button', { name: 'Back to the grid' }))).toBe('0');

  // Back to the grid; maximize it again with its button; double-click a camera tile to swap.
  await shared.hover();
  await expect.poll(() => controlsOpacity(shared.getByRole('button', { name: 'Back to the grid' }))).toBe('1');
  await shared.getByRole('button', { name: 'Back to the grid' }).click();
  await expect(layout(viewerPage)).toHaveAttribute('data-layout', 'grid');
  await expect(shared.getByText('Presenting')).toBeVisible();
  expect((await tileInfo(shared)).visible).toBe(1); // still whole in the grid
  await shared.hover();
  await shared.getByRole('button', { name: `Maximize ${presenter.username}` }).click();
  await expect(shared).toHaveAttribute('data-variant', 'stage');
  await tile(viewerPage, phone.username).dblclick();
  await expect(tile(viewerPage, phone.username)).toHaveAttribute('data-variant', 'stage');
  await expect(shared).toHaveAttribute('data-variant', 'strip');
  await shared.dblclick();
  await expect(shared).toHaveAttribute('data-variant', 'stage');

  // Full screen: the shared screen alone fills the display.
  await shared.hover();
  await shared.getByRole('button', { name: `Show ${presenter.username} full screen` }).click();
  await expect.poll(() => viewerPage.evaluate(() => document.fullscreenElement?.getAttribute('data-tile') ?? null)).toBe(presenter.username);
  await shared.getByRole('button', { name: 'Exit full screen' }).click();
  await expect.poll(() => viewerPage.evaluate(() => document.fullscreenElement === null)).toBe(true);

  // On a phone the shared screen is on the stage too, and not cropped.
  const phoneShared = tile(phonePage, presenter.username);
  await expect(phoneShared).toHaveAttribute('data-variant', 'stage', { timeout: 15_000 });
  await expect.poll(async () => (await tileInfo(phoneShared)).frames, { timeout: 15_000 }).toBe(true);
  expect((await tileInfo(phoneShared)).visible).toBe(1);
  // On a touch screen the tile's buttons are always shown (there is no hover), at a finger-sized 44 px.
  const phoneBack = phoneShared.getByRole('button', { name: 'Back to the grid' });
  expect(await controlsOpacity(phoneBack)).toBe('1');
  expect((await phoneBack.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await phonePage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  // --- The presenter stops: everyone is back to the grid, cameras fill their tiles again.
  await room(presenterPage).getByRole('button', { name: /Stop sharing your screen/ }).click();
  await expect(layout(viewerPage)).toHaveAttribute('data-layout', 'grid', { timeout: 15_000 });
  await expect(shared.getByText('Presenting')).toHaveCount(0);
  await expect(shared.locator('video')).toHaveCSS('object-fit', 'cover');
  await expect(layout(phonePage)).toHaveAttribute('data-layout', 'grid');

  expect(errors).toEqual([]);
});
