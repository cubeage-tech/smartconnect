import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Browser, BrowserContext, expect, Page, test } from './fixtures';
import { acceptInvitationTo, apiAs, createWorkspace, newUser, sendMessage, signUp, tokenOf } from './helpers';

/**
 * Full-app UI audit: every route (signed out, a Team Lead's workspace, a plain
 * member's view of permission-dependent screens, the administrator console),
 * the navigation chrome and calls, at the 11 required viewports — desktop
 * 1280/1440/1920, tablet 768/820/1024, phone 320/360/375/390/430 — plus phone
 * and tablet landscape for the screens used that way, against the real API and
 * a LOCAL throwaway database with local test accounts only.
 *
 * Asserted at every viewport: the screen opens, no page-level horizontal
 * overflow, every open dialog/menu inside the viewport, no uncaught errors.
 * UI_AUDIT_DIR=<dir> additionally saves a screenshot per screen and viewport
 * and report.json (what sticks out, touch targets under 44×44) for review;
 * in that mode findings are recorded, not asserted.
 */

const AUDIT_DIR = process.env.UI_AUDIT_DIR;
const ONLY = process.env.UI_AUDIT_ONLY?.split(',').filter(Boolean);
const SETTLE_MS = Number(process.env.UI_AUDIT_SETTLE_MS ?? 350); // wait after a screen opens, before measuring
const DB = process.env.E2E_DATABASE_URL ?? '';

type Viewport = { name: string; width: number; height: number; touch: boolean; landscape?: boolean };
const VIEWPORTS: Viewport[] = [
  { name: 'desktop-1280', width: 1280, height: 800, touch: false },
  { name: 'desktop-1440', width: 1440, height: 900, touch: false },
  { name: 'desktop-1920', width: 1920, height: 1080, touch: false },
  { name: 'tablet-768', width: 768, height: 1024, touch: true },
  { name: 'tablet-820', width: 820, height: 1180, touch: true },
  { name: 'tablet-1024', width: 1024, height: 768, touch: true },
  { name: 'phone-320', width: 320, height: 568, touch: true },
  { name: 'phone-360', width: 360, height: 800, touch: true },
  { name: 'phone-375', width: 375, height: 812, touch: true },
  { name: 'phone-390', width: 390, height: 844, touch: true },
  { name: 'phone-430', width: 430, height: 932, touch: true },
  // Landscape: phones on their side and the 820 tablet rotated (1024×768 above is the 768 tablet's).
  { name: 'landscape-568x320', width: 568, height: 320, touch: true, landscape: true },
  { name: 'landscape-844x390', width: 844, height: 390, touch: true, landscape: true },
  { name: 'landscape-932x430', width: 932, height: 430, touch: true, landscape: true },
  { name: 'landscape-1180x820', width: 1180, height: 820, touch: true, landscape: true },
];
/** In landscape: the screens a person actually uses on a phone or tablet turned sideways. */
const LANDSCAPE_SCREENS = new Set([
  'home', 'chats', 'channel', 'thread', 'dm', 'group-dm', 'dms', 'activity', 'meetings', 'meetings-calendar', 'meeting-detail',
  'calls', 'call-lobby', 'active-call', 'project', 'task-drawer', 'mention-picker', 'reaction-picker', 'voice-recorder',
  'navigation', 'account-menu', 'search-palette', 'workspace-settings', 'member-home', 'login', 'signup',
  'admin-dashboard', 'admin-user-management', 'admin-user-actions', 'kanban-move-menu', 'channel-menu', 'org-switcher-menu',
]);
/** Calls (media) on a representative subset. */
const KEY = new Set(['desktop-1440', 'tablet-768', 'tablet-1024', 'phone-320', 'phone-375']);

interface Measure {
  overflowX: number;
  offenders: string[];
  smallTargets: string[];
  layers: { label: string; top: number; bottom: number; left: number; right: number }[];
}

const measure = async (page: Page): Promise<Measure> => {
  // A screen that redirects (or a dev-server reload) can replace the document mid-measure: measure the new one.
  for (let attempt = 1; ; attempt++) {
    try {
      return await measureOnce(page);
    } catch (err) {
      if (attempt >= 3 || !/Execution context was destroyed|navigation/i.test((err as Error).message)) throw err;
      await page.waitForLoadState('load').catch(() => undefined);
    }
  }
};

const measureOnce = (page: Page): Promise<Measure> =>
  page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const describe = (el: Element) => {
      const h = el as HTMLElement;
      const name = h.getAttribute('aria-label') ?? h.getAttribute('title') ?? (h.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const cls = typeof h.className === 'string' ? h.className.split(/\s+/).filter(Boolean).slice(0, 5).join('.') : '';
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${name ? ` "${name}"` : ''}`;
    };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const s = getComputedStyle(el);
      return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
    };
    const clipped = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (/(hidden|auto|scroll|clip)/.test(getComputedStyle(p).overflowX)) return true;
      }
      return false;
    };
    const sticking = new Set<Element>();
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      const r = el.getBoundingClientRect();
      if (r.right <= vw + 1 && r.left >= -1) continue;
      if (!visible(el) || clipped(el)) continue;
      sticking.add(el);
    }
    const offenders: string[] = [];
    for (const el of sticking) {
      if (el.parentElement && sticking.has(el.parentElement)) continue;
      const r = el.getBoundingClientRect();
      offenders.push(`${describe(el)} [${Math.round(r.left)}→${Math.round(r.right)} of ${vw}]`);
    }
    const smallTargets: string[] = [];
    const interactive = 'button, a[href], select, input:not([type=hidden]), textarea, [role=button], [role=menuitem], [role=tab], [role=switch], [role=option]';
    for (const el of Array.from(document.querySelectorAll(interactive))) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
      if (el.tagName === 'A' && el.closest('p, .rich-text')) continue; // links inside text
      const input = el as HTMLInputElement;
      if (input.type === 'checkbox' || input.type === 'radio') {
        const label = el.closest('label');
        if (label && label.getBoundingClientRect().height >= 44) continue;
      }
      if (r.width < 44 || r.height < 44) smallTargets.push(`${describe(el).slice(0, 90)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    const layers = Array.from(document.querySelectorAll('[role=dialog], [role=alertdialog], [role=menu], [role=listbox]'))
      .filter(visible)
      .map((d) => {
        const r = d.getBoundingClientRect();
        return { label: describe(d).slice(0, 80), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) };
      });
    return { overflowX: document.documentElement.scrollWidth - vw, offenders: offenders.slice(0, 12), smallTargets, layers };
  });

const createAdmin = () => {
  if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error('Refusing to touch a non-local database.');
  const admin = newUser('auditadmin');
  execFileSync(process.env.E2E_PSQL ?? 'psql', [DB, '-v', 'ON_ERROR_STOP=1', '-qtA', '-v', `username=${admin.username}`, '-v', `email=${admin.email}`, '-v', `password=${admin.password}`], {
    input:
      `CREATE EXTENSION IF NOT EXISTS pgcrypto;\n` +
      `INSERT INTO "User" (id, username, email, password, role, "updatedAt") ` +
      `VALUES (gen_random_uuid()::text, :'username', :'email', crypt(:'password', gen_salt('bf', 12)), 'ADMIN', now());\n`,
  });
  return admin;
};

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

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
/** One page per input mode (mouse / touch), sharing a session. */
const pagesFor = async (browser: Browser, storageState?: StorageState) => {
  const mouse = await (await browser.newContext({ storageState, viewport: { width: 1440, height: 900 } })).newPage();
  const touch = await (await browser.newContext({ storageState, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  for (const p of [mouse, touch]) p.setDefaultTimeout(15_000);
  return { mouse, touch };
};

test('UI audit: every route at every viewport — opens, no horizontal overflow, layers inside the viewport, no page errors', async ({ browser, request }) => {
  test.setTimeout(2_400_000);
  if (AUDIT_DIR) mkdirSync(AUDIT_DIR, { recursive: true });
  const report: Record<string, Record<string, Measure & { error?: string }>> = {};
  const errors: string[] = [];
  let measured = 0;

  // ── Setup: a Team Lead's workspace with a member, messages, a thread, a DM, a project and a meeting.
  const lead = newUser('auditlead');
  const peer = newUser('auditpeer');
  const setupCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await setupCtx.newPage();
  page.setDefaultTimeout(15_000);
  const peerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const peerPage = await peerCtx.newPage();
  peerPage.setDefaultTimeout(15_000);
  await signUp(peerPage, peer);
  await peerPage.waitForURL(/\/[0-9a-f-]{36}\//);
  const peerToken = await tokenOf(peerPage);
  await signUp(page, lead);
  await page.waitForURL(/\/[0-9a-f-]{36}\//);
  const ws = await createWorkspace(page, `Northwind Product Team ${lead.username.slice(-5)}`);
  const general = new URL(page.url()).pathname.split('/')[3];
  const api = apiAs(request, await tokenOf(page));
  const candidates = await (await api.get(`/api/workspaces/${ws}/member-candidates?q=${peer.username}`)).json();
  const peerId = candidates.users.find((u: { username: string }) => u.username === peer.username).id;
  expect((await api.post(`/api/workspaces/${ws}/members`, { userId: peerId })).ok()).toBeTruthy();
  await acceptInvitationTo(request, peerToken, ws);

  await sendMessage(page, 'Welcome to the team channel — roadmap review is on Thursday.');
  await sendMessage(page, 'Long link: https://example.com/a/very/long/path/that/should/wrap/inside/the/message/bubble/without/overflowing?query=1&more=2');
  await peerPage.goto(`/${ws}/c/${general}`);
  await sendMessage(peerPage, `Thanks @${lead.username}! Notes with \`inline code\` and a **bold** word.`);
  await expect(page.getByText('Notes with')).toBeVisible();
  // A thread with one reply.
  await page.locator('[data-message-id]').filter({ hasText: 'roadmap review is on Thursday' }).hover();
  await page.getByRole('button', { name: 'Reply in thread' }).first().click();
  const threadBox = page.getByRole('textbox', { name: 'Reply in thread...' });
  await threadBox.click();
  await threadBox.pressSequentially('Agenda: metrics, hiring, launch dates.');
  await threadBox.press('Enter');
  await expect(page.getByRole('button', { name: /1 reply/ }).first()).toBeVisible();
  // A direct message, a project, a meeting (invitee: the local test peer only).
  const dm = await (await api.post('/api/channels/dm', { targetUserId: peerId, workspaceId: ws })).json();
  await peerPage.goto(`/${ws}/c/${dm.id}`);
  await sendMessage(peerPage, 'Hi! Can you review the launch checklist before Friday?');
  const project = await (await api.post(`/api/workspaces/${ws}/projects`, { name: 'Website relaunch', visibility: 'PRIVATE', key: 'WEB' })).json();
  const start = new Date(Date.now() + 26 * 3600_000);
  start.setMinutes(0, 0, 0);
  const meeting = await (
    await api.post(`/api/workspaces/${ws}/meetings`, {
      title: 'Quarterly roadmap review',
      description: 'Walk through the Q1 roadmap, risks and owners.',
      startsAt: start.toISOString(),
      endsAt: new Date(start.getTime() + 45 * 60_000).toISOString(),
      timezone: 'UTC',
      type: 'VIDEO',
      participantIds: [peerId],
      reminderMinutes: [15],
    })
  ).json();
  const meetingId = meeting.id ?? meeting.meeting?.id;
  const projectId = project.id ?? project.project?.id;
  expect(meetingId && projectId, 'meeting and project created').toBeTruthy();

  // Closure pass: what the screens the first audit did not open need. An organization
  // with a second workspace; tasks with due dates (List, Calendar, Workload, the task
  // drawer, Activity → Tasks); a group conversation; a pending invitation; a join request.
  const extraAccount = async (label: string) => {
    const user = newUser(label);
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    p.setDefaultTimeout(15_000);
    await signUp(p, user);
    await p.waitForURL(/\/[0-9a-f-]{36}\//);
    const token = await tokenOf(p);
    await ctx.close();
    return { user, token };
  };
  const candidateId = async (username: string): Promise<string> =>
    (await (await api.get(`/api/workspaces/${ws}/member-candidates?q=${username}`)).json()).users.find((u: { username: string }) => u.username === username).id;
  const third = await extraAccount('auditthird');
  const thirdId = await candidateId(third.user.username);
  expect((await api.post(`/api/workspaces/${ws}/members`, { userId: thirdId })).ok(), 'third member invited').toBeTruthy();
  await acceptInvitationTo(request, third.token, ws);
  const groupRes = await api.post(`/api/workspaces/${ws}/group-dms`, { userIds: [peerId, thirdId], name: 'Launch crew' });
  expect(groupRes.ok(), await groupRes.text()).toBeTruthy();
  const groupId = (await groupRes.json()).id as string;
  await peerPage.goto(`/${ws}/c/${groupId}`);
  await sendMessage(peerPage, 'Group thread for the launch: copy, pricing page and the support handover.');
  const invitee = await extraAccount('auditinvitee');
  expect((await api.post(`/api/workspaces/${ws}/members`, { userId: await candidateId(invitee.user.username) })).ok(), 'pending invitation').toBeTruthy();
  const joiner = await extraAccount('auditjoiner');
  const inviteLink = await (await api.get(`/api/workspaces/${ws}/invite-link`)).json();
  const joined = await (await apiAs(request, joiner.token).post('/api/workspaces/join', { token: new URL(inviteLink.url).searchParams.get('token') })).json();
  expect(joined.status, 'join request pending').toBe('pending');

  const orgRes = await api.post('/api/organizations', { name: `Northwind Holdings ${lead.username.slice(-5)}` });
  expect(orgRes.ok(), await orgRes.text()).toBeTruthy();
  const orgId = (await orgRes.json()).id as string;
  const supportRes = await api.post('/api/workspaces', { name: `Northwind Support Desk ${lead.username.slice(-5)}`, organizationId: orgId });
  expect(supportRes.ok(), await supportRes.text()).toBeTruthy();
  const supportBody = await supportRes.json();
  const supportId = (supportBody.id ?? supportBody.workspace?.id) as string;

  const me = await (await api.get('/api/auth/me')).json();
  const leadId = (me.id ?? me.user?.id) as string;
  expect((await api.post(`/api/projects/${projectId}/members`, { userId: peerId })).ok(), 'peer added to the project').toBeTruthy();
  const dueIn = (days: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(17, 0, 0, 0);
    return d.toISOString();
  };
  const taskSpecs = [
    { title: 'Draft the launch announcement', priority: 'HIGH', dueDate: dueIn(1), assigneeId: leadId, description: 'Two versions: a blog post and an e-mail to existing customers.' },
    { title: 'Review the onboarding checklist with the support team', status: 'IN_PROGRESS', priority: 'MEDIUM', dueDate: dueIn(3), assigneeId: peerId },
    { title: 'Fix broken links on the pricing page', priority: 'URGENT', dueDate: dueIn(-1), assigneeId: peerId },
    { title: 'Prepare the Q1 metrics dashboard', status: 'IN_REVIEW', priority: 'LOW', dueDate: dueIn(8), assigneeId: leadId },
  ];
  const taskIds: string[] = [];
  for (const spec of taskSpecs) {
    const res = await api.post(`/api/projects/${projectId}/tasks`, spec);
    expect(res.ok(), await res.text()).toBeTruthy();
    taskIds.push((await res.json()).task.id);
  }
  // Task activity for the lead (Activity → Tasks): the peer comments on the lead's task.
  const comment = await apiAs(request, peerToken).post(`/api/tasks/${taskIds[0]}/comments`, { body: 'I can take the e-mail version — draft by tomorrow noon.' });
  expect(comment.ok(), await comment.text()).toBeTruthy();

  const leadPages = await pagesFor(browser, await setupCtx.storageState());
  const peerPages = await pagesFor(browser, await peerCtx.storageState());
  const anonPages = await pagesFor(browser);
  for (const p of [leadPages, peerPages, anonPages].flatMap((x) => [x.mouse, x.touch])) p.on('pageerror', (e) => errors.push(`${p.url()}: ${e.message}`));

  type Screen = { name: string; key?: boolean; open: (p: Page, vp: Viewport) => Promise<void>; close?: (p: Page) => Promise<void> };
  const go = (path: string) => async (p: Page) => {
    await p.goto(path);
    await expect(p.locator('main').first()).toBeVisible();
  };
  const phone = (vp: Viewport) => vp.width < 768;
  /** Opens a route and waits for a piece of its loaded content (not just the frame). */
  const goSee = (path: string, text: string | RegExp) => async (p: Page) => {
    await go(path)(p);
    await expect(p.locator('main').getByText(text).first()).toBeVisible();
  };
  /** Press and hold (touch): the message's action sheet. */
  const longPress = async (p: Page, target: ReturnType<Page['locator']>) => {
    const box = (await target.boundingBox())!;
    const init = { pointerType: 'touch', isPrimary: true, pointerId: 7, clientX: box.x + 40, clientY: box.y + box.height / 2, bubbles: true };
    await target.dispatchEvent('pointerdown', init);
    await p.waitForTimeout(650);
    await target.dispatchEvent('pointerup', init);
  };
  const composer = (p: Page) => p.locator('main [contenteditable="true"]').first();

  const workspaceScreens: Screen[] = [
    { name: 'home', open: go(`/${ws}/home`) },
    { name: 'chats', open: go(`/${ws}/chats`) },
    { name: 'channel', open: go(`/${ws}/c/${general}`) },
    {
      name: 'thread',
      open: async (p, vp) => {
        await go(`/${ws}/c/${general}`)(p);
        // Touch screens: a real tap (click() sends mouse events, whose mousedown focus reveals the action row first).
        const replies = await revealReplies(p);
        if (vp.touch) await replies.tap();
        else await replies.click();
        await expect(p.getByRole('textbox', { name: 'Reply in thread...' })).toBeVisible();
      },
    },
    { name: 'dm', open: go(`/${ws}/c/${dm.id}`) },
    { name: 'dms', open: go(`/${ws}/dms`) },
    { name: 'activity', open: go(`/${ws}/activity`) },
    { name: 'directory-people', open: go(`/${ws}/directory?tab=People`) },
    { name: 'directory-channels', open: go(`/${ws}/directory?tab=Channels`) },
    { name: 'more', open: go(`/${ws}/more`) },
    { name: 'my-workspaces', open: go(`/${ws}/my-workspaces`) },
    { name: 'projects', open: go(`/${ws}/projects`) },
    { name: 'project', open: go(`/${ws}/projects/${projectId}`) },
    { name: 'my-tasks', open: go(`/${ws}/tasks`) },
    { name: 'team-tasks', open: go(`/${ws}/team-tasks`) },
    { name: 'meetings', open: go(`/${ws}/meetings`) },
    { name: 'meeting-detail', open: go(`/${ws}/meetings/${meetingId}`) },
    { name: 'calls', open: go(`/${ws}/calls`) },
    { name: 'workspace-settings', open: go(`/${ws}/settings`) },
    { name: 'organizations', open: go(`/${ws}/organizations`) },
    // ── Closure pass: the screens the first audit did not open.
    { name: 'workspace-index', open: go(`/${ws}`) },
    { name: 'organization-redirect', open: go(`/${ws}/organization`) },
    { name: 'organization', open: goSee(`/${ws}/organizations/${orgId}`, /Northwind Support Desk/) },
    { name: 'organization-members', open: goSee(`/${ws}/organizations/${orgId}?tab=members`, new RegExp(lead.username)) },
    { name: 'organization-settings', open: async (p) => { await go(`/${ws}/organizations/${orgId}?tab=settings`)(p); await expect(p.getByRole('tabpanel')).toBeVisible(); } },
    { name: 'managed-workspace', open: async (p) => { await go(`/${ws}/organizations/${orgId}/workspaces/${supportId}`)(p); await expect(p.getByRole('heading', { level: 1, name: /Northwind Support Desk/ })).toBeVisible(); } },
    { name: 'activity-tasks', open: goSee(`/${ws}/activity?tab=tasks`, /Draft the launch announcement/) },
    { name: 'directory-invitations', open: goSee(`/${ws}/directory?tab=Invitations`, new RegExp(invitee.user.username)) },
    { name: 'directory-join-requests', open: goSee(`/${ws}/directory?tab=Join%20Requests`, new RegExp(joiner.user.username)) },
    { name: 'settings-members', open: goSee(`/${ws}/settings?tab=members`, new RegExp(peer.username)) },
    { name: 'settings-invitations', open: goSee(`/${ws}/settings?tab=invitations`, new RegExp(invitee.user.username)) },
    { name: 'settings-join-requests', open: goSee(`/${ws}/settings?tab=requests`, new RegExp(joiner.user.username)) },
    { name: 'project-list', open: goSee(`/${ws}/projects/${projectId}?view=list`, 'Fix broken links on the pricing page') },
    { name: 'project-calendar', open: goSee(`/${ws}/projects/${projectId}?view=calendar`, /Draft the launch|Review the onboarding/) },
    { name: 'project-workload', open: async (p) => { await go(`/${ws}/projects/${projectId}?view=workload`)(p); await expect(p.getByRole('tabpanel').first()).toBeVisible(); } },
    { name: 'project-overview', open: async (p) => { await go(`/${ws}/projects/${projectId}?view=overview`)(p); await expect(p.getByRole('tabpanel').first()).toBeVisible(); } },
    {
      name: 'task-drawer',
      open: async (p) => {
        await go(`/${ws}/projects/${projectId}?task=${taskIds[0]}`)(p);
        await expect(p.getByRole('dialog').filter({ hasText: 'Draft the launch announcement' })).toBeVisible();
        await expect(p.getByRole('dialog').getByText('I can take the e-mail version')).toBeVisible();
      },
    },
    // Phones show the month with dots (titles below for the chosen day); wait for the calendar itself.
    { name: 'meetings-calendar', open: async (p) => { await go(`/${ws}/meetings?tab=calendar`)(p); await expect(p.locator('#meetings-panel-calendar').getByRole('button', { name: 'Today' })).toBeVisible(); } },
    { name: 'meetings-invitations', open: async (p) => { await go(`/${ws}/meetings?tab=invitations`)(p); await expect(p.locator('#meetings-panel-invitations')).toBeVisible(); } },
    { name: 'meetings-mine', open: goSee(`/${ws}/meetings?tab=mine`, /Quarterly roadmap review/) },
    { name: 'meetings-past', open: async (p) => { await go(`/${ws}/meetings?tab=past`)(p); await expect(p.locator('#meetings-panel-past')).toBeVisible(); } },
    { name: 'group-dm', open: goSee(`/${ws}/c/${groupId}`, 'Group thread for the launch') },
    // The shared ⋮ menu (ui/Menu) on each screen that uses it, opened from a low trigger where possible.
    {
      name: 'kanban-move-menu',
      open: async (p, vp) => {
        await go(`/${ws}/projects/${projectId}`)(p);
        const card = p.locator('[data-task-card]').last();
        await card.evaluate((el) => el.scrollIntoView({ block: 'end', inline: 'nearest' }));
        if (!vp.touch) await card.hover();
        const trigger = card.getByRole('button', { name: /^Move task / });
        if (vp.touch) await trigger.tap();
        else await trigger.click();
        await expect(p.getByRole('menu', { name: /^Move task / })).toBeVisible();
      },
    },
    {
      name: 'channel-menu',
      open: async (p, vp) => {
        await goSee(`/${ws}/c/${general}`, 'Notes with')(p);
        const more = p.getByRole('button', { name: 'More channel actions' });
        if (!(await more.isVisible())) return; // wide conversations show these actions inline
        if (vp.touch) await more.tap();
        else await more.click();
        await expect(p.getByRole('menu', { name: 'More channel actions' })).toBeVisible();
      },
    },
    {
      name: 'org-switcher-menu',
      open: async (p, vp) => {
        await goSee(`/${ws}/organizations/${orgId}`, /Northwind Support Desk/)(p);
        const switcher = p.getByRole('button', { name: 'Switch organization' });
        if (vp.touch) await switcher.tap();
        else await switcher.click();
        await expect(p.getByRole('menu', { name: 'Switch organization' })).toBeVisible();
      },
    },
    {
      name: 'reaction-picker',
      open: async (p, vp) => {
        await goSee(`/${ws}/c/${general}`, 'Notes with')(p);
        const message = p.locator('[data-message-id]').filter({ hasText: 'Notes with' });
        if (vp.touch) {
          // Touch: press and hold → the action sheet with its quick reactions.
          await longPress(p, message);
          await expect(p.getByRole('group', { name: 'Quick reactions' })).toBeVisible();
        } else {
          await message.hover();
          await p.getByRole('button', { name: 'Add reaction' }).first().click();
          await expect(p.getByRole('dialog', { name: 'Choose a reaction' })).toBeVisible();
        }
      },
    },
    {
      name: 'mention-picker',
      open: async (p) => {
        await goSee(`/${ws}/c/${general}`, 'Notes with')(p);
        await composer(p).click();
        await composer(p).pressSequentially('@audit');
        await expect(p.getByRole('listbox', { name: 'People to mention' }).getByRole('option').first()).toBeVisible();
      },
      close: async (p) => {
        await p.keyboard.press('Escape');
        await composer(p).press('ControlOrMeta+a');
        await composer(p).press('Backspace');
      },
    },
    {
      name: 'voice-recorder',
      open: async (p) => {
        await goSee(`/${ws}/c/${general}`, 'Notes with')(p);
        await p.getByRole('button', { name: 'Record voice message' }).click();
        await expect(p.getByRole('button', { name: 'Pause recording' })).toBeVisible();
      },
      close: async (p) => {
        await p.getByRole('button', { name: /^(Close voice recorder|Discard voice message)$/ }).first().click();
      },
    },
    {
      name: 'account-menu',
      open: async (p) => {
        await go(`/${ws}/home`)(p);
        await p.getByRole('button', { name: 'Account menu' }).click();
        await expect(p.getByRole('menu', { name: 'Account' })).toBeVisible();
      },
    },
    {
      name: 'navigation',
      open: async (p, vp) => {
        await go(`/${ws}/home`)(p);
        if (vp.width >= 1280) return; // the sidebar is always on screen
        const opener = p.getByRole('button', { name: 'Open navigation' });
        if (await opener.isVisible()) await opener.click();
        await expect(p.getByRole('navigation', { name: 'Workspaces' })).toBeInViewport();
      },
    },
    {
      name: 'search-palette',
      open: async (p, vp) => {
        if (phone(vp)) {
          await go(`/${ws}/chats`)(p);
          await p.getByRole('button', { name: 'New message' }).click();
        } else {
          await go(`/${ws}/home`)(p);
          await p.getByRole('button', { name: /Search and jump to anything|Jump to/ }).first().click();
        }
        await expect(p.getByRole('dialog').last()).toBeVisible();
      },
    },
    {
      name: 'call-lobby',
      key: true,
      open: async (p) => {
        await go(`/${ws}/c/${dm.id}`)(p);
        await p.getByRole('button', { name: 'Start audio call' }).first().click();
        await expect(p.getByRole('button', { name: 'Start call' })).toBeVisible();
      },
    },
    {
      name: 'active-call',
      key: true,
      open: async (p) => {
        await go(`/${ws}/c/${dm.id}`)(p);
        await p.getByRole('button', { name: 'Start video call' }).first().click();
        await p.getByRole('button', { name: 'Start call' }).click();
        await expect(p.getByTitle('End call')).toBeVisible();
        await p.waitForTimeout(1200);
      },
    },
  ];
  /** A plain member (not a lead or admin): screens whose content depends on permissions. */
  const memberScreens: Screen[] = [
    { name: 'member-home', open: go(`/${ws}/home`) },
    { name: 'member-settings', open: go(`/${ws}/settings`) },
    { name: 'member-team-tasks', open: go(`/${ws}/team-tasks`) },
    { name: 'member-projects', open: go(`/${ws}/projects`) },
    { name: 'member-meeting-detail', open: go(`/${ws}/meetings/${meetingId}`) },
    { name: 'member-more', open: go(`/${ws}/more`) },
    { name: 'member-activity-tasks', open: goSee(`/${ws}/activity?tab=tasks`, /Fix broken links on the pricing page|Review the onboarding checklist/) },
    { name: 'member-directory-people', open: goSee(`/${ws}/directory?tab=People`, new RegExp(lead.username)) },
    { name: 'member-group-dm', open: goSee(`/${ws}/c/${groupId}`, 'Group thread for the launch') },
  ];
  const signedOutScreens: Screen[] = [
    { name: 'login', open: async (p) => { await p.goto('/login'); await expect(p.getByRole('button', { name: 'Sign In' })).toBeVisible(); } },
    { name: 'signup', open: async (p) => { await p.goto('/signup'); await expect(p.locator('form').first()).toBeVisible(); } },
    {
      name: 'admin-login',
      open: async (p) => {
        await p.goto('/login');
        await p.getByRole('button', { name: 'Administrator console' }).click();
        await expect(p.getByLabel('Administrator e-mail')).toBeVisible();
      },
    },
    { name: 'reset-password', open: async (p) => { await p.goto('/reset-password'); await p.waitForLoadState('networkidle'); } },
    { name: 'activate', open: async (p) => { await p.goto('/activate'); await p.waitForLoadState('networkidle'); } },
    { name: 'invite-invalid', open: async (p) => { await p.goto('/invite/not-a-real-token'); await p.waitForLoadState('networkidle'); } },
    { name: 'join-workspace', open: async (p) => { await p.goto('/join-workspace'); await p.waitForLoadState('networkidle'); } },
  ];

  const run = async (screen: Screen, p: Page, vp: Viewport) => {
    if (ONLY && !ONLY.includes(screen.name)) return;
    if (vp.landscape && !LANDSCAPE_SCREENS.has(screen.name)) return;
    if (screen.key && !KEY.has(vp.name) && !vp.landscape) return;
    report[screen.name] ??= {};
    let error: string | undefined;
    try {
      await screen.open(p, vp);
      await p.waitForTimeout(SETTLE_MS);
    } catch (err) {
      error = (err as Error).message.split('\n')[0];
    }
    const m = await measure(p);
    report[screen.name][vp.name] = { ...m, ...(error ? { error } : {}) };
    measured++;
    if (AUDIT_DIR) {
      await p.screenshot({ path: `${AUDIT_DIR}/${vp.name}--${screen.name}.png` });
      writeFileSync(`${AUDIT_DIR}/report.json`, JSON.stringify({ report, errors }, null, 2)); // kept current, so a crash keeps what was measured
    } else {
      expect.soft(error, `${vp.name} ${screen.name}: could not open`).toBeUndefined();
      expect.soft(m.overflowX, `${vp.name} ${screen.name}: horizontal overflow (${m.offenders.join(' | ')})`).toBeLessThanOrEqual(1);
      for (const l of m.layers) {
        expect.soft(l.left >= -1 && l.right <= vp.width + 1 && l.top >= -1 && l.bottom <= vp.height + 1, `${vp.name} ${screen.name}: ${l.label} outside the viewport ${JSON.stringify(l)}`).toBe(true);
      }
    }
    // Leave calls, lobbies, menus, dialogs, drafts and the recorder before the next screen.
    if (screen.close) await screen.close(p).catch(() => undefined);
    const end = p.getByTitle('End call');
    if (await end.count()) await end.first().click().catch(() => undefined);
    const cancel = p.getByRole('button', { name: /^Cancel$/ });
    if (await cancel.count()) await cancel.first().click({ timeout: 2000 }).catch(() => undefined);
    await p.keyboard.press('Escape').catch(() => undefined);
  };

  for (const vp of VIEWPORTS) {
    const pick = (x: { mouse: Page; touch: Page }) => (vp.touch ? x.touch : x.mouse);
    for (const p of [leadPages, peerPages, anonPages].map(pick)) await p.setViewportSize({ width: vp.width, height: vp.height });
    for (const s of workspaceScreens) await run(s, pick(leadPages), vp);
    for (const s of memberScreens) await run(s, pick(peerPages), vp);
    for (const s of signedOutScreens) await run(s, pick(anonPages), vp);
  }

  // The administrator console, every section.
  const admin = createAdmin();
  const adminPages = await pagesFor(browser);
  for (const [mode, p] of Object.entries(adminPages) as ['mouse' | 'touch', Page][]) {
    p.on('pageerror', (e) => errors.push(`admin: ${e.message}`));
    await p.setViewportSize(mode === 'touch' ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    await p.goto('/login');
    await p.getByRole('button', { name: 'Administrator console' }).click();
    await p.getByLabel('Administrator e-mail').fill(admin.email);
    await p.locator('input[type="password"]').fill(admin.password);
    await p.getByRole('button', { name: 'Sign In' }).click();
    await p.waitForURL(/\/admin$/);
  }
  const sections = ['Dashboard', 'User Management', 'Team Management', 'Workspace Overview', 'Channel Management', 'Audit Logs', 'Content Moderation', 'File Storage'];
  for (const vp of VIEWPORTS) {
    const p = vp.touch ? adminPages.touch : adminPages.mouse;
    await p.setViewportSize({ width: vp.width, height: vp.height });
    for (const section of sections) {
      await run(
        {
          name: `admin-${section.toLowerCase().replace(/\s+/g, '-')}`,
          open: async (ap) => {
            await ap.goto('/admin');
            await ap.getByRole('button', { name: section, exact: true }).first().click();
            await ap.waitForTimeout(500);
          },
        },
        p,
        vp
      );
    }
  }

  // User Management: the ⋮ actions of the last loaded account, scrolled to the bottom of the screen.
  for (const vp of VIEWPORTS) {
    const p = vp.touch ? adminPages.touch : adminPages.mouse;
    await p.setViewportSize({ width: vp.width, height: vp.height });
    await run(
      {
        name: 'admin-user-actions',
        open: async (ap) => {
          await ap.goto('/admin');
          await ap.getByRole('button', { name: 'User Management', exact: true }).first().click();
          const last = ap.getByRole('button', { name: /^Actions for / }).last();
          await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
          if (vp.touch) await last.tap();
          else await last.click();
          await expect(ap.getByRole('menu', { name: /^Actions for / })).toBeVisible();
        },
      },
      p,
      vp
    );
  }

  if (AUDIT_DIR) writeFileSync(`${AUDIT_DIR}/report.json`, JSON.stringify({ report, errors }, null, 2));
  console.log(`UI audit: ${Object.keys(report).length} screens, ${measured} screen×viewport combinations measured across ${VIEWPORTS.length} viewports`);
  expect.soft(errors, 'uncaught page errors').toEqual([]);
});
