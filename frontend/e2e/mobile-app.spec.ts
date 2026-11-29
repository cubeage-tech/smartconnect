import { execFileSync } from 'node:child_process';
import { Browser, BrowserContext, expect, Locator, Page, test } from './fixtures';
import { acceptInvitationTo, apiAs, createWorkspace, newUser, sendMessage, signUp, tokenOf } from './helpers';

/**
 * Mobile / tablet / desktop regressions found by the UI audit (e2e/ui-audit.spec.ts),
 * in real Chromium against a LOCAL throwaway database:
 *  - a tap on "1 reply" opens the thread on a 320×568 phone (a tap's focus no longer
 *    inserts the message action row mid-tap); keyboard focus and hover still show it;
 *  - Activity: the header no longer slides under the tabs; meta text stays in its card;
 *  - Admin audit log: names and times no longer overlap; details get the row's width;
 *  - long names wrap in the Home greeting; workspace badges stay inside their cards;
 *  - touch screens: the main controls meet the 44×44 floor; mouse layouts keep their density.
 * Closure pass:
 *  - tab strips that don't fit show it (fading edge + chevron) and keep the selected tab in view;
 *  - the composer's formatting controls are 44px on touch screens, the rest in "More formatting";
 *  - dialog footers use the shared buttons; breadcrumbs and filters have 44px touch areas;
 *  - safe areas (emulated insets): portrait notch and home indicator, landscape side insets;
 *  - the on-screen keyboard (emulated as interactive-widget=resizes-content does) and back navigation.
 */

const DB = process.env.E2E_DATABASE_URL ?? '';
type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
type Box = { x: number; y: number; width: number; height: number };

const box = async (l: Locator) => (await l.boundingBox())!;
const intersects = (a: Box, b: Box) => a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;
const within = (a: Box, b: Box) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.width <= b.x + b.width + 0.5 && a.y + a.height <= b.y + b.height + 0.5;
const expectTarget = async (l: Locator, label: string, min = 44) => {
  const b = await box(l);
  expect.soft(Math.round(b.width), `${label}: width`).toBeGreaterThanOrEqual(min);
  expect.soft(Math.round(b.height), `${label}: height`).toBeGreaterThanOrEqual(min);
};
const pageAt = async (browser: Browser, state: StorageState | undefined, width: number, height: number, touch: boolean) => {
  const context = await browser.newContext({ storageState: state, viewport: { width, height }, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  return page;
};

let lead: StorageState;
let ws = '';
let general = '';
let admin: { email: string; password: string };
let leadName = '';
let projectId = '';
let orgId = '';

test.beforeAll(async ({ browser, request }) => {
  test.setTimeout(240_000);
  const leadUser = newUser('mobileleadlongname'); // ~32 characters: long, but a valid @mention (40 max)
  const peer = newUser('mobilepeer');
  leadName = leadUser.username;
  const leadCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await leadCtx.newPage();
  page.setDefaultTimeout(15_000);
  const peerPage = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  peerPage.setDefaultTimeout(15_000);
  await signUp(peerPage, peer);
  await peerPage.waitForURL(/\/[0-9a-f-]{36}\//);
  const peerToken = await tokenOf(peerPage);
  await signUp(page, leadUser);
  await page.waitForURL(/\/[0-9a-f-]{36}\//);
  ws = await createWorkspace(page, `Mobile regression team with a long workspace name ${leadUser.username.slice(-5)}`);
  general = new URL(page.url()).pathname.split('/')[3];
  const api = apiAs(request, await tokenOf(page));
  const peerId = (await (await api.get(`/api/workspaces/${ws}/member-candidates?q=${peer.username}`)).json()).users.find(
    (u: { username: string }) => u.username === peer.username
  ).id;
  expect((await api.post(`/api/workspaces/${ws}/members`, { userId: peerId })).ok()).toBeTruthy();
  await acceptInvitationTo(request, peerToken, ws);
  // The audit's failing case: a thread parent and a long link, so a 320×568 phone is
  // scrolled (kept at the bottom) with the "1 reply" control still on screen.
  await sendMessage(page, 'Thread parent: the roadmap review moves to Thursday.');
  await sendMessage(page, 'Long link: https://example.com/a/very/long/path/that/should/wrap/inside/the/message/bubble/without/overflowing?query=1&more=2');
  await page.locator('[data-message-id]').filter({ hasText: 'Thread parent' }).hover();
  await page.getByRole('button', { name: 'Reply in thread' }).first().click();
  const reply = page.getByRole('textbox', { name: 'Reply in thread...' });
  await reply.click();
  await reply.pressSequentially('A reply in the thread.');
  await reply.press('Enter');
  await expect(page.getByRole('button', { name: /1 reply/ }).first()).toBeVisible();
  // A mention for the lead's Activity.
  await peerPage.goto(`/${ws}/c/${general}`);
  await sendMessage(peerPage, `Hey @${leadUser.username}, a mention that should wrap nicely in the Activity list.`);
  // Closure pass: a project (task filters, view tabs) and an organization (breadcrumbs).
  const project = await (await api.post(`/api/workspaces/${ws}/projects`, { name: 'Website relaunch', visibility: 'PRIVATE', key: 'WEB' })).json();
  projectId = project.id ?? project.project?.id;
  const organization = await (await api.post('/api/organizations', { name: `Mobile Holdings ${leadUser.username.slice(-5)}` })).json();
  orgId = organization.id;
  expect(projectId && orgId, 'project and organization created').toBeTruthy();
  lead = await leadCtx.storageState();

  if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error('Refusing to touch a non-local database.');
  const a = newUser('mobileadmin');
  execFileSync(process.env.E2E_PSQL ?? 'psql', [DB, '-v', 'ON_ERROR_STOP=1', '-qtA', '-v', `username=${a.username}`, '-v', `email=${a.email}`, '-v', `password=${a.password}`], {
    input:
      `CREATE EXTENSION IF NOT EXISTS pgcrypto;\n` +
      `INSERT INTO "User" (id, username, email, password, role, "updatedAt") ` +
      `VALUES (gen_random_uuid()::text, :'username', :'email', crypt(:'password', gen_salt('bf', 12)), 'ADMIN', now());\n`,
  });
  admin = a;
  await leadCtx.close();
  await peerPage.context().close();
});

test('320×568 phone: tapping "1 reply" opens the thread; a tap does not insert the action row', async ({ browser }) => {
  const p = await pageAt(browser, lead, 320, 568, true);
  await p.goto(`/${ws}/c/${general}`);
  const parent = p.locator('[data-message-id]').filter({ hasText: 'Thread parent' });
  await expect(parent.getByRole('button', { name: /1 reply/ })).toBeInViewport();
  // The list is scrolled (that is what made the old tap miss).
  expect(
    await parent.evaluate((el) => {
      let s: HTMLElement | null = el.parentElement;
      while (s && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement;
      return s ? s.scrollHeight - s.clientHeight : 0;
    }),
    'conversation scrolls at 320×568'
  ).toBeGreaterThan(0);
  // A tap on the message text: no action row (touch uses press-and-hold).
  await parent.getByText('the roadmap review moves to Thursday').tap();
  await expect(parent.getByRole('toolbar', { name: 'Message actions' })).toBeHidden();
  await parent.getByRole('button', { name: /1 reply/ }).tap();
  await expect(p.getByRole('textbox', { name: 'Reply in thread...' })).toBeVisible();
  await expect(p.getByText('A reply in the thread.')).toBeVisible();
});

test('desktop: message actions still appear on hover and on keyboard focus', async ({ browser }) => {
  const p = await pageAt(browser, lead, 1440, 900, false);
  await p.goto(`/${ws}/c/${general}`);
  const parent = p.locator('[data-message-id]').filter({ hasText: 'Thread parent' });
  await parent.hover();
  await expect(parent.getByRole('toolbar', { name: 'Message actions' })).toBeVisible();
  await p.mouse.move(5, 5);
  await expect(parent.getByRole('toolbar', { name: 'Message actions' })).toBeHidden();
  // Keyboard: focus the message (it is focusable) the way Tab does — the toolbar appears.
  await parent.focus();
  await p.keyboard.press('Shift+Tab');
  await p.keyboard.press('Tab');
  await expect(parent.getByRole('toolbar', { name: 'Message actions' })).toBeVisible();
});

for (const [width, height] of [
  [320, 568],
  [375, 812],
] as const) {
  test(`${width}px Activity: the header sits below the tabs and the list stays inside its cards`, async ({ browser }) => {
    const p = await pageAt(browser, lead, width, height, true);
    await p.goto(`/${ws}/activity`);
    const heading = p.getByRole('heading', { name: 'Activity', level: 1 });
    await expect(heading).toBeVisible();
    const tabs = await box(p.getByRole('tablist', { name: 'Activity type' }));
    expect(intersects(await box(heading), tabs), 'heading overlaps the tabs').toBe(false);
    expect((await box(heading)).y).toBeGreaterThanOrEqual(tabs.y + tabs.height - 0.5);
    const item = p.getByRole('list', { name: 'Activity' }).getByRole('button').first();
    await expect(item).toBeVisible();
    const card = await box(item);
    expect(within(await box(item.locator('time')), card), 'time inside its card').toBe(true);
    expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test('320px: a long name wraps in the Home greeting; workspace badges stay inside their cards', async ({ browser }) => {
  const p = await pageAt(browser, lead, 320, 568, true);
  await p.goto(`/${ws}/home`);
  const greeting = p.getByRole('heading', { level: 1 }).filter({ hasText: leadName });
  await expect(greeting).toBeVisible();
  expect(await greeting.evaluate((h) => h.scrollWidth - h.clientWidth), 'greeting clipped').toBeLessThanOrEqual(0);
  await p.goto(`/${ws}/my-workspaces`);
  const card = p.getByRole('article').first();
  await expect(card).toBeVisible();
  expect(within(await box(card.getByText(/^(Owner|Admin)$/i).first()), await box(card)), 'badge inside the card').toBe(true);
});

test('375px admin audit log: names and times do not overlap; details use the row width', async ({ browser }) => {
  const p = await pageAt(browser, undefined, 375, 812, true);
  await p.goto('/login');
  await p.getByRole('button', { name: 'Administrator console' }).click();
  await p.getByLabel('Administrator e-mail').fill(admin.email);
  await p.locator('input[type="password"]').fill(admin.password);
  await p.getByRole('button', { name: 'Sign In' }).click();
  await p.waitForURL(/\/admin$/);
  await p.getByRole('button', { name: 'Audit Logs', exact: true }).first().click();
  const row = p.locator('main .divide-y > div').first();
  await expect(row).toBeVisible();
  const name = await box(row.locator('span.font-bold').first());
  const time = await box(row.locator('div.whitespace-nowrap').first());
  const details = await box(row.locator('p').first());
  const rowBox = await box(row);
  expect(intersects(name, time), 'name overlaps time').toBe(false);
  expect(details.width, 'details width').toBeGreaterThan(rowBox.width * 0.6);
});

test('touch: main controls meet the 44×44 floor on phones and tablets; desktop keeps its density', async ({ browser }) => {
  // Phone 375×812.
  const phone = await pageAt(browser, lead, 375, 812, true);
  await phone.goto(`/${ws}/home`);
  await expectTarget(phone.getByRole('button', { name: 'Account menu' }), 'phone: Account menu');
  await expectTarget(phone.getByRole('button', { name: 'Open navigation' }), 'phone: Open navigation');
  const nav = phone.getByRole('navigation', { name: 'Main' });
  for (const item of await nav.getByRole('button').all()) await expectTarget(item, `phone tab bar: ${await item.textContent()}`);
  await phone.goto(`/${ws}/c/${general}`);
  for (const name of ['Attach file', 'Add emoji', 'Record voice message', 'Start audio call', 'Start video call', 'Channel settings']) {
    const control = phone.getByRole('button', { name, exact: true }).first();
    if (await control.isVisible()) await expectTarget(control, `phone: ${name}`);
  }
  expect.soft((await box(phone.getByRole('button', { name: /^Send/ }).first())).height, 'phone: Send height').toBeGreaterThanOrEqual(44);
  // Tablet 1024×768 (touch, sidebar shown).
  const tablet = await pageAt(browser, lead, 1024, 768, true);
  await tablet.goto(`/${ws}/home`);
  expect.soft((await box(tablet.getByRole('button', { name: 'Meetings', exact: true }).first())).height, 'tablet: sidebar item height').toBeGreaterThanOrEqual(44);
  await expectTarget(tablet.getByRole('button', { name: 'Create a workspace' }), 'tablet: rail button');
  // Desktop 1440×900 (mouse): unchanged density.
  const desktop = await pageAt(browser, lead, 1440, 900, false);
  await desktop.goto(`/${ws}/c/${general}`);
  const attach = await box(desktop.getByRole('button', { name: 'Attach file', exact: true }).first());
  expect(Math.round(attach.height), 'desktop: composer buttons keep 32px').toBe(32);
  expect(Math.round((await box(desktop.getByRole('button', { name: 'Account menu' }))).height), 'desktop: account menu keeps 36px').toBe(36);
});

test('320×568 admin console: lists are never clipped, content never pans sideways, workspace details open from a tap', async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await pageAt(browser, undefined, 320, 568, true);
  await p.goto('/login');
  await p.getByRole('button', { name: 'Administrator console' }).click();
  await p.getByLabel('Administrator e-mail').fill(admin.email);
  await p.locator('input[type="password"]').fill(admin.password);
  await p.getByRole('button', { name: 'Sign In' }).click();
  await p.waitForURL(/\/admin$/);
  for (const section of ['User Management', 'Team Management', 'Workspace Overview', 'Channel Management', 'Audit Logs', 'File Storage']) {
    await p.getByRole('button', { name: section, exact: true }).first().click();
    await p.waitForTimeout(1000);
    const problems = await p.evaluate(() => {
      const out: string[] = [];
      const scroller = document.querySelector('main .app-scrollbar') as HTMLElement | null;
      if (scroller && scroller.scrollWidth > scroller.clientWidth + 1) out.push(`content pans sideways (${scroller.scrollWidth}/${scroller.clientWidth})`);
      // A card that hides overflow while holding much more than it shows (and does not scroll) cuts rows off.
      for (const e of Array.from(document.querySelectorAll('main *')) as HTMLElement[]) {
        const s = getComputedStyle(e);
        if (/hidden|clip/.test(s.overflowY) && e.clientHeight > 40 && e.scrollHeight > e.clientHeight + 40) {
          out.push(`${e.getAttribute('aria-label') ?? e.className.toString().slice(0, 50)} shows ${e.clientHeight}/${e.scrollHeight}px`);
        }
      }
      return out;
    });
    expect.soft(problems, `${section} at 320×568`).toEqual([]);
  }
  // A phone user swipes the workspaces table and taps "View details".
  await p.getByRole('button', { name: 'Workspace Overview', exact: true }).first().click();
  const table = p.getByRole('table', { name: 'Workspaces' });
  await expect(table).toBeVisible();
  const details = p.getByRole('button', { name: /^View details for / }).first();
  await details.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await table.evaluate((t) => {
    const wrap = t.parentElement!;
    wrap.scrollLeft = wrap.scrollWidth;
  });
  const b = await box(details);
  await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  await expect(p.getByRole('dialog')).toBeVisible();
});

/** The message list is virtualized: on a short screen, scroll it up (as a person would) until "1 reply" is rendered. */
const revealReplies = async (p: Page) => {
  const replies = p.getByRole('button', { name: /1 reply/ }).first();
  const list = p.locator('main [data-virtuoso-scroller]').first();
  for (let i = 0; i < 12 && !(await replies.isVisible()); i++) {
    const b = (await list.boundingBox())!;
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await p.mouse.wheel(0, -300);
    await p.waitForTimeout(150);
  }
  return replies;
};
/** Whether a tap at (x, y) lands on the element — what a person's finger actually hits. */
const sameElement = async (page: Page, l: Locator, x: number, y: number) =>
  page.evaluate(
    ([px, py, el]) => {
      const hit = document.elementFromPoint(px as number, py as number);
      return !!hit && (hit === el || (el as Element).contains(hit));
    },
    [x, y, await l.elementHandle()] as const
  );

test('a tab strip that does not fit says so: a fading edge with a chevron that scrolls it; the selected tab stays in view', async ({ browser }) => {
  const phone = await pageAt(browser, lead, 375, 812, true);
  await phone.goto(`/${ws}/meetings`);
  await expect(phone.getByRole('tablist', { name: 'Meeting views' })).toBeVisible();
  const next = phone.locator('[data-strip-scroll="end"]');
  await expect(next).toBeVisible();
  await expect(phone.locator('[data-strip-scroll="start"]')).toHaveCount(0);
  await expectTarget(next, 'phone: chevron');
  await next.tap();
  await expect(phone.locator('[data-strip-scroll="start"]')).toBeVisible();
  // A deep link to the last tab scrolls it into view.
  await phone.goto(`/${ws}/meetings?tab=past`);
  const past = phone.getByRole('tab', { name: 'Past' });
  await expect(past).toHaveAttribute('aria-selected', 'true');
  await expect(past).toBeInViewport({ ratio: 0.95 });
  // The same component everywhere: project views on a phone, the People directory's own strip.
  await phone.goto(`/${ws}/projects/${projectId}?view=overview`);
  await expect(phone.getByRole('tab', { name: /Overview/ })).toBeInViewport({ ratio: 0.95 });
  await phone.goto(`/${ws}/directory?tab=Join%20Requests`);
  await expect(phone.locator('main').getByRole('button', { name: /^Join Requests/ })).toBeInViewport({ ratio: 0.95 });
  expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  // Wide screens: everything fits, nothing is added.
  const desk = await pageAt(browser, lead, 1440, 900, false);
  await desk.goto(`/${ws}/meetings`);
  await expect(desk.getByRole('tablist', { name: 'Meeting views' })).toBeVisible();
  await expect(desk.locator('[data-strip-scroll]')).toHaveCount(0);
});

test('composer formatting: 44px controls on tablets and phones with the rest in "More formatting"; desktop keeps all 15 inline', async ({ browser }) => {
  const INLINE = ['Bold', 'Italic', 'Strikethrough', 'Inline code', 'Link', 'Bulleted list', 'Numbered list'];
  const MENU = ['Underline', 'Quote', 'Code block', 'Heading', 'Align left', 'Align center', 'Align right'];
  for (const [w, h] of [[820, 1180], [1024, 768]]) {
    const page = await pageAt(browser, lead, w, h, true);
    await page.goto(`/${ws}/c/${general}`);
    const toolbar = page.getByRole('toolbar', { name: 'Formatting' });
    await expect(toolbar).toBeVisible();
    for (const name of [...INLINE, 'More formatting']) await expectTarget(toolbar.getByRole('button', { name, exact: true }), `${w}: ${name}`);
    for (const name of MENU) await expect(toolbar.getByRole('button', { name, exact: true })).toBeHidden();
    expect(await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth), `${w}: the toolbar fits without scrolling`).toBeLessThanOrEqual(1);

    const editor = page.locator('main [contenteditable="true"]').first();
    await editor.tap();
    await editor.pressSequentially('Quote this line');
    await toolbar.getByRole('button', { name: 'More formatting' }).tap();
    const menu = page.getByRole('menu', { name: 'More formatting' });
    await expect(menu.getByRole('menuitemcheckbox')).toHaveText(MENU);
    await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const m = await box(menu);
    expect(within(m, { x: 0, y: 0, width: w, height: h }), `${w}: menu on screen ${JSON.stringify(m)}`).toBe(true);
    for (const item of await menu.getByRole('menuitemcheckbox').all()) await expectTarget(item, `${w}: menu item`);
    await menu.getByRole('menuitemcheckbox', { name: 'Quote' }).tap();
    await expect(menu).toBeHidden();
    await expect(editor.locator('blockquote')).toContainText('Quote this line');
    // The editor kept focus (no keyboard flicker on a tablet).
    expect(await page.evaluate(() => document.activeElement?.getAttribute('contenteditable'))).toBe('true');
    await editor.press('ControlOrMeta+a');
    await editor.press('Backspace');
  }

  // Phone with formatting shown: a narrow toolbar keeps fewer controls inline.
  const phone = await pageAt(browser, lead, 375, 812, true);
  await phone.goto(`/${ws}/c/${general}`);
  await phone.getByRole('button', { name: 'Show formatting' }).tap();
  const phoneBar = phone.getByRole('toolbar', { name: 'Formatting' });
  for (const name of ['Bold', 'Italic', 'Link', 'Bulleted list', 'More formatting']) await expectTarget(phoneBar.getByRole('button', { name, exact: true }), `375: ${name}`);
  expect(await phoneBar.evaluate((el) => el.scrollWidth - el.clientWidth), '375: the toolbar fits').toBeLessThanOrEqual(1);
  await phoneBar.getByRole('button', { name: 'More formatting' }).tap();
  await expect(phone.getByRole('menu', { name: 'More formatting' }).getByRole('menuitemcheckbox')).toHaveText(['Underline', 'Strikethrough', 'Inline code', 'Numbered list', ...MENU.slice(1)]);

  // Desktop: all 15 inline at their compact size, no "More formatting".
  const desk = await pageAt(browser, lead, 1440, 900, false);
  await desk.goto(`/${ws}/c/${general}`);
  const deskBar = desk.getByRole('toolbar', { name: 'Formatting' });
  for (const name of [...INLINE, ...MENU]) {
    const b = await box(deskBar.getByRole('button', { name, exact: true }));
    expect(Math.round(b.height), `desktop ${name}`).toBeLessThan(32);
  }
  await expect(deskBar.getByRole('button', { name: 'More formatting' })).toBeHidden();
});

test('Profile and New message dialogs use the shared footer buttons (40px desktop, 44px touch)', async ({ browser }) => {
  for (const [w, h, touch, expected] of [[1440, 900, false, 40], [820, 1180, true, 44], [390, 844, true, 44]] as const) {
    const page = await pageAt(browser, lead, w, h, touch);
    await page.goto(`/${ws}/home`);
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Profile & preferences' }).click();
    const profile = page.getByRole('dialog', { name: 'Profile & preferences' });
    await expect(profile.getByRole('button', { name: 'Save' })).toBeEnabled();
    for (const name of ['Cancel', 'Save']) expect(Math.round((await box(profile.getByRole('button', { name, exact: true }))).height), `${w} profile ${name}`).toBe(expected);
    await profile.getByRole('button', { name: 'Cancel', exact: true }).click();
    if (w < 768) continue; // on phones, Chats' "New message" opens the jump-to palette instead
    await page.goto(`/${ws}/c/${general}`);
    await page.getByRole('button', { name: 'Start a new conversation' }).click();
    const dialog = page.getByRole('dialog', { name: 'New message' });
    for (const name of ['Cancel', 'Start conversation']) expect(Math.round((await box(dialog.getByRole('button', { name, exact: true }))).height), `${w} new message ${name}`).toBe(expected);
  }
});

test('touch: breadcrumbs and list filters take a 44px tap; desktop keeps their compact look', async ({ browser }) => {
  const phone = await pageAt(browser, lead, 375, 812, true);
  // Breadcrumbs: a tap 14px above or below the link's text still lands on the link.
  await phone.goto(`/${ws}/organizations/${orgId}`);
  const crumb = phone.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Organizations' });
  await expectTarget(crumb, 'breadcrumb');
  // Project task filters.
  await phone.goto(`/${ws}/projects/${projectId}`);
  const filters = phone.getByRole('search', { name: 'Filter tasks' });
  for (const name of ['Search tasks', 'Filter by assignee', 'Filter by priority', 'Filter by label']) {
    const control = name === 'Search tasks' ? filters.getByRole('searchbox') : filters.getByLabel(name);
    expect(Math.round((await box(control)).height), name).toBeGreaterThanOrEqual(44);
  }
  await expectTarget(phone.getByRole('link', { name: 'Projects' }).first(), 'project back link', 24);
  // Invitation status chips keep their look; the tap area around them is 44px tall — and a tap
  // anywhere on a chip (even when they wrap onto two rows) selects that chip, never a neighbour.
  await phone.goto(`/${ws}/settings?tab=invitations`);
  const group = phone.getByRole('group', { name: 'Filter invitations by status' });
  await group.evaluate((el) => el.scrollIntoView({ block: 'center' })); // clear of the tab bar
  const chips = await group.getByRole('button').all();
  for (const chip of chips) {
    const c = await box(chip);
    expect(c.height, 'chip keeps its compact look').toBeLessThan(32);
    for (const y of [c.y + 1, c.y + c.height / 2, c.y + c.height - 1]) expect(await sameElement(phone, chip, c.x + c.width / 2, y), 'a tap on the chip selects it').toBe(true);
  }
  const first = await box(chips[0]);
  expect(await sameElement(phone, chips[0], first.x + first.width / 2, first.y - 8), 'a tap just above the first row hits its chip').toBe(true);
  const last = await box(chips[chips.length - 1]);
  expect(await sameElement(phone, chips[chips.length - 1], last.x + last.width / 2, last.y + last.height + 8), 'a tap just below the last row hits its chip').toBe(true);

  // Desktop: same look as before.
  const desk = await pageAt(browser, lead, 1440, 900, false);
  await desk.goto(`/${ws}/organizations/${orgId}`);
  const deskCrumb = desk.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Organizations' });
  expect((await box(deskCrumb)).height, 'desktop breadcrumb').toBeLessThan(20);
  await desk.goto(`/${ws}/projects/${projectId}`);
  expect(Math.round((await box(desk.getByRole('search', { name: 'Filter tasks' }).getByLabel('Filter by priority'))).height), 'desktop filter').toBe(32);
});

test('safe areas (emulated insets): portrait notch and home indicator; landscape side insets', async ({ browser }) => {
  // Portrait iPhone-like insets: status bar / notch 47px, home indicator 34px.
  const page = await pageAt(browser, lead, 390, 844, true);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34, left: 0, right: 0 } });
  await page.goto(`/${ws}/home`);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  for (const item of await page.getByRole('navigation', { name: 'Main' }).getByRole('button').all()) {
    const b = await box(item);
    expect(b.y + b.height, 'tab bar item above the home indicator').toBeLessThanOrEqual(844 - 34 + 0.5);
  }
  expect((await box(page.getByRole('button', { name: 'Account menu' }))).y, 'header below the notch').toBeGreaterThanOrEqual(47 - 0.5);
  await page.goto(`/${ws}/c/${general}`);
  expect((await box(page.getByRole('button', { name: 'Back to chats' }))).y, 'conversation header below the notch').toBeGreaterThanOrEqual(47 - 0.5);
  const send = await box(page.getByRole('button', { name: 'Send' }));
  expect(send.y + send.height, 'composer above the home indicator').toBeLessThanOrEqual(844 - 34 + 0.5);

  // Landscape: the notch and rounded corners are at the sides.
  await page.setViewportSize({ width: 844, height: 390 });
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 21, left: 47, right: 47 } });
  for (const path of [`/${ws}/c/${general}`, `/${ws}/home`, `/${ws}/meetings`]) {
    await page.goto(path);
    await expect(page.locator('main').first()).toBeVisible();
    await page.waitForTimeout(300);
    const intruders = await page.evaluate(() => {
      const out: string[] = [];
      // The part of a control that can be seen: clipped by its scrolling / overflow-hidden ancestors.
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect();
        let [left, right, top, bottom] = [r.left, r.right, r.top, r.bottom];
        for (let p = el.parentElement; p; p = p.parentElement) {
          if (getComputedStyle(p).overflowX === 'visible') continue;
          const c = p.getBoundingClientRect();
          [left, right, top, bottom] = [Math.max(left, c.left), Math.min(right, c.right), Math.max(top, c.top), Math.min(bottom, c.bottom)];
        }
        return { left, right, width: right - left, height: bottom - top, top, bottom };
      };
      for (const el of Array.from(document.querySelectorAll('button, a[href], input, select, textarea, [contenteditable="true"], [role=tab]'))) {
        const r = visible(el);
        const s = getComputedStyle(el);
        if (r.width < 1 || r.height < 1 || s.visibility === 'hidden' || r.bottom < 0 || r.top > innerHeight) continue;
        if (r.left < 47 - 0.5 || r.right > innerWidth - 47 + 0.5) out.push(`${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)} [${Math.round(r.left)}→${Math.round(r.right)}]`);
      }
      return out;
    });
    expect(intruders, `${path}: controls under the side insets`).toEqual([]);
  }
});

test('phone keyboard (emulated: the layout viewport shrinks, as interactive-widget=resizes-content does): composer and latest message stay on screen', async ({ browser }) => {
  const page = await pageAt(browser, lead, 390, 844, true);
  await page.goto(`/${ws}/c/${general}`);
  const editor = page.locator('main [contenteditable="true"]').first();
  await editor.tap();
  await page.setViewportSize({ width: 390, height: 844 - 336 }); // a typical phone keyboard
  await expect(editor).toBeFocused();
  for (const l of [editor, page.getByRole('button', { name: 'Send' }), page.getByRole('button', { name: 'Back to chats' })]) await expect(l).toBeInViewport({ ratio: 1 });
  await expect(page.locator('[data-message-id]').last()).toBeInViewport();
  await editor.pressSequentially('Typed with the keyboard up');
  await editor.press('Enter'); // a phone: Enter is a new line, Send sends
  await editor.pressSequentially('second line');
  await page.getByRole('button', { name: 'Send' }).tap();
  await expect(page.locator('[data-message-id]').last()).toContainText('second line');
  await expect(page.locator('[data-message-id]').last()).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test('phone back navigation: browser Back and the in-app back controls return to where the person came from', async ({ browser }) => {
  const page = await pageAt(browser, lead, 390, 844, true);
  await page.goto(`/${ws}/chats`);
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Chats' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: /^#General/ }).tap();
  await page.waitForURL(new RegExp(`/c/${general}`));
  await page.goBack();
  await page.waitForURL(/\/chats$/);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.goForward();
  await page.waitForURL(new RegExp(`/c/${general}`));
  await page.getByRole('button', { name: 'Back to chats' }).tap();
  await page.waitForURL(/\/chats$/);
  // Tab bar destinations are history entries too.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Activity' }).tap();
  await page.waitForURL(/\/activity/);
  await page.goBack();
  await page.waitForURL(/\/chats$/);
  // A project: its back link, then browser Back twice returns through the history.
  await page.goto(`/${ws}/meetings`);
  await page.goto(`/${ws}/projects/${projectId}`);
  await page.getByRole('link', { name: 'Projects' }).first().tap();
  await page.waitForURL(/\/projects$/);
  await page.goBack();
  await page.waitForURL(new RegExp(`/projects/${projectId}`));
  await page.goBack();
  await page.waitForURL(/\/meetings$/);
});

test('landscape phones: messages get the room, a thread opens from a tap, a call can be started, the account menu fits', async ({ browser }) => {
  for (const [w, h] of [[844, 390], [568, 320]]) {
    const page = await pageAt(browser, lead, w, h, true);
    await page.goto(`/${ws}/c/${general}`);
    // The formatting row folds behind "Aa" on a short screen, as on a phone.
    await expect(page.getByRole('toolbar', { name: 'Formatting' })).toBeHidden();
    await page.getByRole('button', { name: 'Show formatting' }).tap();
    await expect(page.getByRole('toolbar', { name: 'Formatting' })).toBeVisible();
    await page.getByRole('button', { name: 'Hide formatting' }).tap();
    // A thread from a tap.
    await (await revealReplies(page)).tap();
    await expect(page.getByRole('textbox', { name: 'Reply in thread...' })).toBeVisible();
    await page.getByRole('button', { name: 'Close thread' }).tap();
    // The call lobby keeps "Start call" on screen; the call starts.
    await page.getByRole('button', { name: 'Start video call' }).first().tap();
    const start = page.getByRole('button', { name: 'Start call' });
    await expect(start).toBeInViewport({ ratio: 1 });
    await start.tap();
    await expect(page.getByTitle('End call')).toBeVisible();
    await page.getByTitle('End call').click();
    // The account menu fits the screen; its last item can be reached.
    await page.goto(`/${ws}/home`);
    await page.getByRole('button', { name: 'Account menu' }).tap();
    const menu = page.getByRole('menu', { name: 'Account' });
    const m = await box(menu);
    expect(m.y + m.height, `${w}×${h}: menu inside the screen`).toBeLessThanOrEqual(h + 0.5);
    const last = menu.getByRole('menuitem').last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
  }
});


test('admin ⋮ account actions: never clipped — the last accounts open upwards with Reactivate on screen; Suspend and Reactivate work; follows scroll and resize', async ({ browser, request }) => {
  test.setTimeout(180_000);
  const signIn = async (w: number, h: number, touch: boolean) => {
    const p = await pageAt(browser, undefined, w, h, touch);
    await p.goto('/login');
    await p.getByRole('button', { name: 'Administrator console' }).click();
    await p.getByLabel('Administrator e-mail').fill(admin.email);
    await p.locator('input[type="password"]').fill(admin.password);
    await p.getByRole('button', { name: 'Sign In' }).click();
    await p.waitForURL(/\/admin$/);
    return p;
  };
  const desk = await signIn(1440, 900, false);
  const api = apiAs(request, await tokenOf(desk));
  // Twelve accounts, the first created suspended: the list is newest first, so it is the last row.
  const prefix = `menuprobe${Date.now().toString(36)}`;
  const names = Array.from({ length: 12 }, (_, i) => `${prefix}${String(i + 1).padStart(2, '0')}`);
  for (const [i, username] of names.entries()) {
    const res = await api.post('/api/admin/users', { username, loginId: `${username}@example.test`, password: 'Menu-Probe-2026!', status: i === 0 ? 'SUSPENDED' : 'ACTIVE' });
    expect(res.ok(), await res.text()).toBeTruthy();
  }
  const statusOf = async (username: string) =>
    ((await (await api.get(`/api/admin/users?q=${username}`)).json()).users as { username: string; status: string }[]).find((u) => u.username === username)?.status;

  const phone = await signIn(375, 812, true);
  for (const [p, w, h] of [[desk, 1440, 900], [phone, 375, 812]] as const) {
    const touch = p === phone;
    await p.getByRole('button', { name: 'User Management', exact: true }).first().click();
    await p.getByPlaceholder(/Search by name/).fill(prefix);
    const triggers = p.getByRole('button', { name: new RegExp(`^Actions for ${prefix}`) });
    await expect(triggers).toHaveCount(12);
    const last = p.getByRole('button', { name: `Actions for ${names[0]}` });
    if (touch) await expectTarget(last, `${w}: ⋮ trigger`);

    // The last account, scrolled to the bottom of the screen.
    await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await (touch ? last.tap() : last.click());
    const menu = p.getByRole('menu', { name: `Actions for ${names[0]}` });
    await expect(menu).toHaveAttribute('data-side', 'above');
    const m = await box(menu);
    expect(within(m, { x: 0, y: 0, width: w, height: h }), `${w}: menu on screen ${JSON.stringify(m)}`).toBe(true);
    expect(m.y + m.height, `${w}: menu ends above its ⋮`).toBeLessThanOrEqual((await box(last)).y + 0.5);
    const reactivate = menu.getByRole('menuitem', { name: 'Reactivate' });
    await expect(reactivate).toBeInViewport({ ratio: 1 });
    const r = await box(reactivate);
    expect(await sameElement(p, reactivate, r.x + r.width / 2, r.y + r.height / 2), `${w}: a tap on Reactivate reaches it`).toBe(true);
    if (touch) expect(Math.round(r.height), `${w}: Reactivate height`).toBeGreaterThanOrEqual(44);
    expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${w}: no sideways overflow`).toBeLessThanOrEqual(1);

    await p.keyboard.press('Escape');
    // It follows its trigger when the list scrolls, and stays on screen when the window changes size (a middle row).
    const mid = p.getByRole('button', { name: `Actions for ${names[5]}` });
    await mid.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await (touch ? mid.tap() : mid.click());
    const midMenu = p.getByRole('menu', { name: `Actions for ${names[5]}` });
    await expect(midMenu).toBeVisible();
    const gap = async () => {
      const t = await box(mid);
      const b = await box(midMenu);
      return Math.round((await midMenu.getAttribute('data-side')) === 'above' ? t.y - (b.y + b.height) : b.y - (t.y + t.height));
    };
    expect(await gap(), `${w}: menu next to its ⋮`).toBe(4);
    const before = (await box(mid)).y;
    const scrolled = await mid.evaluate((el) => {
      let s = el.parentElement;
      while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
      const from = s?.scrollTop ?? 0;
      s?.scrollBy(0, -120);
      return (s?.scrollTop ?? 0) !== from;
    });
    expect(scrolled, `${w}: the account list scrolled`).toBe(true);
    await expect.poll(async () => Math.round((await box(mid)).y - before)).toBeGreaterThan(50);
    await expect.poll(gap, `${w}: the menu followed its ⋮`).toBe(4);
    await p.setViewportSize({ width: w, height: h - 200 });
    await expect.poll(async () => { const b = await box(midMenu); return b.y >= -0.5 && b.y + b.height <= h - 200 + 0.5; }, `${w}: on screen after a resize`).toBe(true);
    await p.setViewportSize({ width: w, height: h });
    await p.keyboard.press('Escape');
    await expect(midMenu).toHaveCount(0);

    await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await (touch ? last.tap() : last.click());
    await expect(menu).toBeVisible();
    // Escape closes it (focus back on ⋮); a press elsewhere closes it too.
    await p.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(last).toBeFocused();
    await (touch ? last.tap() : last.click());
    await expect(menu).toBeVisible();
    await (touch ? p.getByRole('heading', { level: 1 }).first().tap() : p.mouse.click(5, 5));
    await expect(menu).toHaveCount(0);

    // The first account opens below its ⋮.
    const first = p.getByRole('button', { name: `Actions for ${names[11]}` });
    await first.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await (touch ? first.tap() : first.click());
    await expect(p.getByRole('menu', { name: `Actions for ${names[11]}` })).toHaveAttribute('data-side', 'below');
    await p.keyboard.press('Escape');

    // Reactivate the suspended account from its (formerly clipped) menu, then suspend it again with Suspend.
    await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await (touch ? last.tap() : last.click());
    await (touch ? reactivate.tap() : reactivate.click());
    await expect.poll(() => statusOf(names[0])).toBe('ACTIVE');
    await expect(menu).toHaveCount(0);
    await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await (touch ? last.tap() : last.click());
    const suspend = menu.getByRole('menuitem', { name: 'Suspend' });
    await expect(suspend).toBeInViewport({ ratio: 1 });
    await (touch ? suspend.tap() : suspend.click());
    await expect.poll(() => statusOf(names[0])).toBe('SUSPENDED');
  }
});

test('shared ⋮ menus elsewhere — Kanban Move task, channel header, organization switcher — open on screen with every item reachable, at desktop, tablet, phone and landscape', async ({ browser, request }) => {
  test.setTimeout(240_000);
  const setup = await pageAt(browser, lead, 1440, 900, false);
  await setup.goto(`/${ws}/home`);
  const api = apiAs(request, await tokenOf(setup));
  const run = Date.now().toString(36).slice(-5);
  const titles = Array.from({ length: 5 }, (_, i) => `Menu check ${run} ${i + 1}`);
  for (const title of titles) expect((await api.post(`/api/projects/${projectId}/tasks`, { title, status: 'TODO' })).ok()).toBeTruthy();
  const statusOf = async (title: string) =>
    ((await (await api.get(`/api/projects/${projectId}/tasks`)).json()).tasks as { title: string; status: string }[]).find((t) => t.title === title)?.status;

  /** The menu is inside the screen and each item can be brought into view and hit (it scrolls when capped). */
  const onScreen = async (p: Page, menu: Locator, w: number, h: number, label: string) => {
    const m = await box(menu);
    expect(within(m, { x: 0, y: 0, width: w, height: h }), `${label}: menu on screen ${JSON.stringify(m)}`).toBe(true);
    const items = await menu.getByRole('menuitem').all();
    expect(items.length, `${label}: items`).toBeGreaterThan(0);
    for (const item of items) {
      await item.evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
      const b = await box(item);
      expect(await sameElement(p, item, b.x + b.width / 2, b.y + b.height / 2), `${label}: "${(await item.textContent())?.trim()}" reachable`).toBe(true);
    }
  };

  for (const [w, h, touch] of [[1440, 900, false], [820, 1180, true], [375, 812, true], [844, 390, true]] as const) {
    const p = await pageAt(browser, lead, w, h, touch);
    const press = (l: Locator) => (touch ? l.tap() : l.click());

    // Kanban: the last card on the board.
    await p.goto(`/${ws}/projects/${projectId}`);
    const cards = p.locator('[data-task-card]').filter({ hasText: `Menu check ${run}` });
    await expect(cards).toHaveCount(5);
    const lastCard = cards.last();
    await lastCard.evaluate((el) => el.scrollIntoView({ block: 'end', inline: 'nearest' }));
    if (!touch) await lastCard.hover();
    await press(lastCard.getByRole('button', { name: /^Move task / }));
    const moveMenu = p.getByRole('menu', { name: /^Move task / });
    await expect(moveMenu).toBeVisible();
    await onScreen(p, moveMenu, w, h, `${w}×${h} Kanban`);
    if (w === 1440) {
      const title = (await lastCard.getAttribute('aria-label'))!.replace(/^[^:]+: /, '');
      await moveMenu.getByRole('menuitem', { name: 'Move to Done' }).click();
      await expect(moveMenu).toHaveCount(0);
      await expect.poll(() => statusOf(title)).toBe('DONE');
    } else {
      await p.keyboard.press('Escape');
      await expect(moveMenu).toHaveCount(0);
    }

    // Channel header: in narrow conversations its actions sit behind ⋮ (wide ones show them inline).
    await p.goto(`/${ws}/c/${general}`);
    const more = p.getByRole('button', { name: 'More channel actions' });
    await expect(p.locator('main [contenteditable="true"]').first()).toBeVisible();
    // Rendered once the channel's permissions load (the menu has no items before): wait for it on narrow layouts.
    if (w < 1440) await expect(more).toBeVisible();
    else await expect(more).toBeHidden();
    if (w < 1440) {
      await press(more);
      const channelMenu = p.getByRole('menu', { name: 'More channel actions' });
      await expect(channelMenu).toBeVisible();
      await onScreen(p, channelMenu, w, h, `${w}×${h} channel header`);
      await p.keyboard.press('Escape');
      await expect(channelMenu).toHaveCount(0);
      await expect(more).toBeFocused();
    }

    // Organization switcher.
    await p.goto(`/${ws}/organizations/${orgId}`);
    const switcher = p.getByRole('button', { name: 'Switch organization' });
    await press(switcher);
    const orgMenu = p.getByRole('menu', { name: 'Switch organization' });
    await expect(orgMenu).toBeVisible();
    await onScreen(p, orgMenu, w, h, `${w}×${h} organization switcher`);
    // A press on blank page space outside the menu (main's top-left padding) closes it.
    const mainBox = await box(p.locator('main').first());
    if (touch) await p.touchscreen.tap(mainBox.x + 6, mainBox.y + 6);
    else await p.mouse.click(mainBox.x + 6, mainBox.y + 6);
    await expect(orgMenu).toHaveCount(0);
  }
});
