import { execFileSync } from 'node:child_process';
import { Browser, BrowserContext, expect, Page, test } from './fixtures';
import { acceptInvitationTo, apiAs, createWorkspace, newUser, sendMessage, signUp, tokenOf } from './helpers';

/**
 * Every kind of dialog built on the shared Modal, opened for real (local
 * throwaway database, local test accounts, no e-mail provider) at desktop,
 * tablet and phone widths, wherever the screen offers that dialog:
 * meetings, sound / profile / security settings, people, channel and
 * conversation dialogs, workspace and member management, tasks and projects,
 * organizations, a confirmation, and the administrator console.
 *
 * For each: the dialog fits the viewport, the close button is a 44×44 target
 * inside it, footer buttons are fully visible and never overlap (44px tall on
 * touch screens), the page does not scroll sideways, and Escape closes it.
 * Checks are soft, so a run lists every problem.
 */

type Vp = { name: string; width: number; height: number; touch: boolean };
const DESKTOP: Vp = { name: '1440', width: 1440, height: 900, touch: false };
const LAPTOP_TOUCH: Vp = { name: '1024', width: 1024, height: 768, touch: true };
const TABLET: Vp = { name: '768', width: 768, height: 1024, touch: true };
const PHONE: Vp = { name: '320', width: 320, height: 568, touch: true };
const ALL = [DESKTOP, LAPTOP_TOUCH, TABLET, PHONE];
const WIDE = [DESKTOP, LAPTOP_TOUCH]; // entry points in the desktop sidebar / hover actions
const NOT_PHONE = [DESKTOP, LAPTOP_TOUCH, TABLET];

const DB = process.env.E2E_DATABASE_URL ?? '';

type Ctx = { ws: string; general: string; dmId: string; meetingId: string; peerName: string };
const sessions: Partial<Record<Who, Awaited<ReturnType<BrowserContext['storageState']>>>> = {};
/** `as`: who opens it — the workspace's Team Lead (default) or a user with a pending invitation. */
type Who = 'lead' | 'invitee';
type Dialog = { name: string; at: Vp[]; as?: Who; open: (p: Page, c: Ctx) => Promise<void> };

const fromAccountMenu = (item: string) => async (p: Page, c: Ctx) => {
  await p.goto(`/${c.ws}/home`);
  await p.getByRole('button', { name: 'Account menu' }).click();
  await p.getByRole('menuitem', { name: item }).click();
};
const click = (path: (c: Ctx) => string, name: string | RegExp) => async (p: Page, c: Ctx) => {
  await p.goto(path(c));
  await p.getByRole('button', { name }).first().click();
};

const DIALOGS: Dialog[] = [
  { name: 'Schedule meeting', at: ALL, open: click((c) => `/${c.ws}/meetings`, 'Schedule meeting') },
  { name: 'Meeting: invite people', at: ALL, open: click((c) => `/${c.ws}/meetings/${c.meetingId}`, /Invite people/) },
  { name: 'Call & notification sounds', at: ALL, open: fromAccountMenu('Call & notification sounds') },
  { name: 'Profile & preferences', at: ALL, open: fromAccountMenu('Profile & preferences') },
  { name: 'Password & security', at: ALL, open: fromAccountMenu('Password & security') },
  {
    name: 'Member profile',
    at: ALL,
    open: async (p, c) => {
      await p.goto(`/${c.ws}/directory?tab=People`);
      await p.getByRole('button', { name: `View profile of ${c.peerName}` }).click();
    },
  },
  { name: 'Conversation details', at: ALL, open: click((c) => `/${c.ws}/c/${c.dmId}`, /^Conversation details/) },
  { name: 'Delete workspace', at: ALL, open: click((c) => `/${c.ws}/settings`, 'Delete workspace') },
  // T.36: a Team Lead running the workspace creates accounts; another manager invites existing ones.
  { name: 'Add members (Team Lead)', at: ALL, open: click((c) => `/${c.ws}/directory?tab=People`, 'Add members') },
  {
    // Settings → Members → "Add people": the one Add members dialog (AddMembersDialog) on Existing users, for any workspace manager.
    name: 'Add people (Settings → Members)',
    at: ALL,
    open: async (p, c) => {
      await p.goto(`/${c.ws}/settings`);
      await p.getByRole('tab', { name: /^Members/ }).click();
      await p.getByRole('button', { name: 'Add people', exact: true }).click();
    },
  },
  {
    name: 'Pending invitations',
    as: 'invitee',
    at: ALL,
    open: async (p) => {
      // "/" redirects into a workspace (often a conversation, which on phones has no app header):
      // wait for that, then use the workspace's Home, which has the header everywhere.
      await p.goto('/');
      await p.waitForURL(/\/[0-9a-f-]{36}\//);
      await p.goto(`/${new URL(p.url()).pathname.split('/')[1]}/home`);
      await expect(p.locator('main').first()).toBeVisible();
      const opener = p.getByRole('button', { name: 'Open navigation' });
      if (await opener.isVisible()) await opener.click(); // phones and tablets: the rail is in the drawer
      await p.getByRole('button', { name: /^Workspace invitations \(\d+\)$/ }).click();
    },
  },
  { name: 'Create a channel', at: WIDE, open: click((c) => `/${c.ws}/c/${c.general}`, 'Create a channel') },
  { name: 'New conversation', at: WIDE, open: click((c) => `/${c.ws}/c/${c.general}`, 'Start a new conversation') },
  { name: 'Channel settings', at: NOT_PHONE, open: click((c) => `/${c.ws}/c/${c.general}`, 'Channel settings') },
  { name: 'Add people to the channel', at: WIDE, open: click((c) => `/${c.ws}/c/${c.general}`, 'Add people') },
  { name: 'Invite people to the workspace', at: NOT_PHONE, open: click((c) => `/${c.ws}/home`, 'Invite People') },
  { name: 'Create a workspace', at: WIDE, open: click((c) => `/${c.ws}/home`, 'Create a workspace') },
  { name: 'New project', at: ALL, open: click((c) => `/${c.ws}/projects`, /New project/) },
  { name: 'Team task', at: WIDE, open: click((c) => `/${c.ws}/team-tasks`, /Create task/) },
  { name: 'New organization', at: WIDE, open: click((c) => `/${c.ws}/organizations`, /New organization|Create organization/) },
  {
    name: 'Confirmation: delete message',
    at: WIDE,
    open: async (p, c) => {
      await p.goto(`/${c.ws}/c/${c.general}`);
      const message = p.locator('[data-message-id]').filter({ hasText: 'Welcome to the team channel' });
      if (p.viewportSize()!.width >= 1280) {
        // Mouse: the hover toolbar.
        await message.hover();
        await p.getByRole('button', { name: 'Delete message' }).first().click();
      } else {
        // Touch: press and hold, then the message's action sheet.
        const box = (await message.boundingBox())!;
        const init = { pointerType: 'touch', isPrimary: true, pointerId: 7, clientX: box.x + 40, clientY: box.y + box.height / 2, bubbles: true };
        await message.dispatchEvent('pointerdown', init);
        await p.waitForTimeout(650);
        await message.dispatchEvent('pointerup', init);
        await p.getByRole('dialog', { name: /^Message from/ }).getByRole('button', { name: 'Delete message' }).click();
      }
    },
  },
];

const ADMIN_DIALOGS: { name: string; section: string; button: string | RegExp; then?: (p: Page) => Promise<void> }[] = [
  { name: 'Admin: create user', section: 'User Management', button: 'Create user' },
  { name: 'Admin: add Team Lead', section: 'Team Management', button: 'Add Team Lead' },
  { name: 'Admin: workspace details', section: 'Workspace Overview', button: /^View details for / },
  {
    // Creating a Team Lead with no e-mail provider shows the one-time sign-in details.
    name: 'Admin: one-time credentials',
    section: 'Team Management',
    button: 'Add Team Lead',
    then: async (p) => {
      const dialog = p.getByRole('dialog', { name: 'Add Team Lead' });
      await dialog.getByLabel('E-mail address').fill(newUser('mlead').email);
      await dialog.getByRole('button', { name: 'Create Team Lead' }).click();
      await expect(p.getByRole('dialog', { name: 'Team Lead invitation' })).toBeVisible();
    },
  },
];

type Box = { top: number; bottom: number; left: number; right: number; width: number; height: number };
const measure = (p: Page) =>
  p.evaluate(() => {
    const box = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const dialogs = Array.from(document.querySelectorAll('[role=dialog]'));
    const d = dialogs[dialogs.length - 1]; // the topmost
    const footer = d.querySelector('[data-modal-footer]');
    return {
      count: dialogs.length,
      vw: document.documentElement.clientWidth,
      vh: window.innerHeight,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      dialog: box(d),
      close: d.querySelector('[data-modal-close]') ? box(d.querySelector('[data-modal-close]')!) : null,
      footer: footer ? box(footer) : null,
      buttons: footer ? Array.from(footer.querySelectorAll('button')).map((b) => ({ ...box(b), label: (b.textContent ?? '').trim() })) : [],
    };
  });

const inside = (a: Box, b: { left: number; right: number; top: number; bottom: number }) =>
  a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
const overlap = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

const check = async (p: Page, vp: Vp, name: string) => {
  const where = `${vp.name}px ${name}`;
  const dialog = p.getByRole('dialog').last();
  await expect.soft(dialog, `${where}: opens`).toBeVisible();
  if (!(await dialog.isVisible())) return;
  // Measure the settled dialog, not a frame of its entrance (sheet-in / scale-in):
  // wait for every finite animation to end (spinners run forever and are skipped).
  // A fixed pause could land on the last frame of the ease-out — 43.99997 px for a 44 px target.
  await p.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)))
        .map((animation) => animation.finished.catch(() => undefined))
    )
  );
  const m = await measure(p);
  const viewport = { left: 0, top: 0, right: m.vw, bottom: m.vh };
  expect.soft(m.overflowX, `${where}: page overflow`).toBeLessThanOrEqual(0);
  expect.soft(inside(m.dialog, viewport), `${where}: dialog inside the viewport ${JSON.stringify(m.dialog)}`).toBe(true);
  expect.soft(m.close, `${where}: close button`).not.toBeNull();
  if (m.close) {
    expect.soft(Math.min(m.close.width, m.close.height), `${where}: close target`).toBeGreaterThanOrEqual(44);
    expect.soft(inside(m.close, m.dialog) && inside(m.close, viewport), `${where}: close inside`).toBe(true);
  }
  for (const b of m.buttons) {
    expect.soft(inside(b, m.footer!) && inside(b, viewport), `${where}: "${b.label}" visible ${JSON.stringify(b)}`).toBe(true);
    if (vp.touch) expect.soft(b.height, `${where}: "${b.label}" touch height`).toBeGreaterThanOrEqual(44);
  }
  for (let i = 0; i < m.buttons.length; i++)
    for (let j = i + 1; j < m.buttons.length; j++)
      expect.soft(overlap(m.buttons[i], m.buttons[j]), `${where}: "${m.buttons[i].label}" overlaps "${m.buttons[j].label}"`).toBe(false);
  await p.keyboard.press('Escape');
  await expect.soft(p.getByRole('dialog'), `${where}: Escape closes`).toHaveCount(m.count - 1);
};

const contextFor = (browser: Browser, vp: Vp, storageState?: Awaited<ReturnType<BrowserContext['storageState']>>) =>
  browser.newContext({ storageState, viewport: { width: vp.width, height: vp.height }, ...(vp.touch ? { hasTouch: true, isMobile: true } : {}) });

let ctx: Ctx;
let storage: Awaited<ReturnType<BrowserContext['storageState']>>;
let admin: { email: string; password: string };

test.beforeAll(async ({ browser, request }) => {
  test.setTimeout(240_000);
  const lead = newUser('mimpact');
  const peer = newUser('mpeer');
  const leadCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await leadCtx.newPage();
  const peerPage = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signUp(peerPage, peer);
  await peerPage.waitForURL(/\/[0-9a-f-]{36}\//);
  const peerToken = await tokenOf(peerPage);
  await signUp(page, lead);
  await page.waitForURL(/\/[0-9a-f-]{36}\//);
  const ws = await createWorkspace(page, `Modal impact ${lead.username.slice(-5)}`);
  const general = new URL(page.url()).pathname.split('/')[3];
  const api = apiAs(request, await tokenOf(page));
  const candidates = await (await api.get(`/api/workspaces/${ws}/member-candidates?q=${peer.username}`)).json();
  const peerId = candidates.users.find((u: { username: string }) => u.username === peer.username).id;
  expect((await api.post(`/api/workspaces/${ws}/members`, { userId: peerId })).ok()).toBeTruthy();
  await acceptInvitationTo(request, peerToken, ws);
  // A third person with an invitation they have not answered yet.
  const invitee = newUser('minvitee');
  const inviteePage = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signUp(inviteePage, invitee);
  await inviteePage.waitForURL(/\/[0-9a-f-]{36}\//);
  const inviteeId = (await (await api.get(`/api/workspaces/${ws}/member-candidates?q=${invitee.username}`)).json()).users.find(
    (u: { username: string }) => u.username === invitee.username
  ).id;
  expect((await api.post(`/api/workspaces/${ws}/members`, { userId: inviteeId })).ok(), 'invitation sent').toBeTruthy();
  sessions.invitee = await inviteePage.context().storageState();
  await sendMessage(page, 'Welcome to the team channel — roadmap review is on Thursday.');
  const dm = await (await api.post('/api/channels/dm', { targetUserId: peerId, workspaceId: ws })).json();
  const start = new Date(Date.now() + 26 * 3600_000);
  start.setMinutes(0, 0, 0);
  const meeting = await (
    await api.post(`/api/workspaces/${ws}/meetings`, {
      title: 'Quarterly roadmap review',
      startsAt: start.toISOString(),
      endsAt: new Date(start.getTime() + 45 * 60_000).toISOString(),
      timezone: 'UTC',
      type: 'VIDEO',
      participantIds: [],
      reminderMinutes: [15],
    })
  ).json();
  ctx = { ws, general, dmId: dm.id, meetingId: meeting.id ?? meeting.meeting?.id, peerName: peer.username };
  storage = await leadCtx.storageState();
  sessions.lead = storage;

  // A local administrator for the console dialogs (LOCAL database only — the helpers' guard).
  if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error('Refusing to touch a non-local database.');
  const a = newUser('madmin');
  execFileSync(process.env.E2E_PSQL ?? 'psql', [DB, '-v', 'ON_ERROR_STOP=1', '-qtA', '-v', `username=${a.username}`, '-v', `email=${a.email}`, '-v', `password=${a.password}`], {
    input:
      `CREATE EXTENSION IF NOT EXISTS pgcrypto;\n` +
      `INSERT INTO "User" (id, username, email, password, role, "updatedAt") ` +
      `VALUES (gen_random_uuid()::text, :'username', :'email', crypt(:'password', gen_salt('bf', 12)), 'ADMIN', now());\n`,
  });
  admin = a;
  await leadCtx.close();
  await peerPage.context().close();
  await inviteePage.context().close();
});

for (const vp of ALL) {
  test(`${vp.name}px: every Modal-based dialog available at this width`, async ({ browser }) => {
    test.setTimeout(300_000);
    const errors: string[] = [];
    const contexts: BrowserContext[] = [];
    const pages: Partial<Record<Who, Page>> = {};
    const pageAs = async (who: Who) => {
      if (pages[who]) return pages[who]!;
      const context = await contextFor(browser, vp, sessions[who]);
      contexts.push(context);
      const page = await context.newPage();
      page.setDefaultTimeout(15_000); // a missing control fails fast, by name, instead of using up the test
      page.on('pageerror', (e) => errors.push(e.message));
      return (pages[who] = page);
    };
    for (const d of DIALOGS.filter((x) => x.at.includes(vp))) {
      const p = await pageAs(d.as ?? 'lead');
      try {
        await d.open(p, ctx);
      } catch (err) {
        expect.soft(false, `${vp.name}px ${d.name}: could not open (${(err as Error).message.split('\n')[0]})`).toBe(true);
        continue;
      }
      await check(p, vp, d.name);
    }

    // The administrator console.
    const adminCtx = await contextFor(browser, vp);
    const ap = await adminCtx.newPage();
    ap.setDefaultTimeout(15_000);
    ap.on('pageerror', (e) => errors.push(e.message));
    await ap.goto('/login');
    await ap.getByRole('button', { name: 'Administrator console' }).click();
    await ap.getByLabel('Administrator e-mail').fill(admin.email);
    await ap.locator('input[type="password"]').fill(admin.password);
    await ap.getByRole('button', { name: 'Sign In' }).click();
    await ap.waitForURL(/\/admin$/); // signed in (the sign-in page itself is /admin/login)
    for (const d of ADMIN_DIALOGS) {
      try {
        await ap.goto('/admin');
        await ap.getByRole('button', { name: d.section, exact: true }).first().click();
        const trigger = ap.getByRole('button', { name: d.button }).first();
        await trigger.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' })); // e.g. a wide table on a phone
        await trigger.click();
        if (d.then) await d.then(ap);
      } catch (err) {
        expect.soft(false, `${vp.name}px ${d.name}: could not open (${(err as Error).message.split('\n')[0]})`).toBe(true);
        continue;
      }
      await check(ap, vp, d.name);
    }
    expect.soft(errors, `${vp.name}px: page errors`).toEqual([]);
    await adminCtx.close();
    for (const c of contexts) await c.close();
  });
}
