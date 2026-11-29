import { Browser, expect, Page, test } from './fixtures';
import { API_URL, apiAs, createWorkspace, logIn, newUser, signOut, signUp, tokenOf, trackPageErrors } from './helpers';

/**
 * Workspace invitations as persistent notifications (Activity → Invitations)
 * and the one Add members dialog, end to end in real Chromium against the
 * real API and a LOCAL throwaway database:
 *  - an invitation is an entry in the invitee's notification centre that
 *    survives a reload and signing out and in, counts on the Activity badge,
 *    is answered from there (accept / decline, the existing endpoints), and
 *    then shows its real state — accepted, declined, cancelled — with nothing
 *    left to answer, in every open tab, live;
 *  - Add members is the same dialog from People → Add members, Settings →
 *    Members (Add people / Add team member) and "Invite your team", always for
 *    the workspace it was opened from.
 */
const fresh = async (browser: Browser, width = 1440, height = 900) => (await browser.newContext({ viewport: { width, height } })).newPage();
const UUID = '[0-9a-f-]{36}';

const goToInvitations = async (page: Page) => {
  await page.getByRole('button', { name: /^Activity/ }).first().click();
  await page.waitForURL(/\/activity/);
  await page.getByRole('tab', { name: /^Invitations/ }).click();
  return page.getByRole('list', { name: 'Workspace invitations' });
};
const entryFor = (page: Page, workspaceName: string) => page.getByRole('list', { name: 'Workspace invitations' }).getByRole('listitem').filter({ hasText: workspaceName });
const meId = async (page: Page) => {
  const res = await page.request.get(`${API_URL}/api/auth/me`, { headers: { Authorization: `Bearer ${await tokenOf(page)}` } });
  return ((await res.json()) as { id: string }).id;
};

/** People → Add members → Existing users: select one person, send, confirm (the confirmation names this workspace). */
const inviteFromPeople = async (lead: Page, workspaceId: string, workspaceName: string, username: string) => {
  await lead.goto(`/${workspaceId}/directory?tab=People`);
  await lead.getByRole('button', { name: 'Add members' }).click();
  const dialog = lead.getByRole('dialog', { name: 'Add members' });
  await expect(dialog.getByRole('tab', { name: 'Existing users' })).toHaveAttribute('aria-selected', 'true');
  await dialog.getByLabel('Search people').fill(username);
  await dialog.getByRole('checkbox', { name: new RegExp(`\\(@${username}\\)$`) }).check();
  await dialog.getByRole('button', { name: 'Send 1 invitation' }).click();
  await lead.getByRole('dialog', { name: `Invite ${username} to ${workspaceName}?` }).getByRole('button', { name: 'Send 1 invitation' }).click();
  await expect(dialog.getByRole('status')).toHaveText('1 invitation sent.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
};

test('an invitation is a persistent notification: after a reload and a new sign-in, answered from Activity, every open tab updated, membership once', async ({ browser, request }) => {
  test.setTimeout(180_000);
  const invitee = await fresh(browser);
  const inviteeUser = newUser('noteinv');
  await signUp(invitee, inviteeUser);
  await invitee.waitForURL(new RegExp(`/${UUID}/`));
  const inviteeErrors = trackPageErrors(invitee);

  const lead = await fresh(browser);
  const leadUser = newUser('notelead');
  await signUp(lead, leadUser);
  const wsName = `Notify ${Date.now().toString(36)}`;
  const workspaceId = await createWorkspace(lead, wsName);
  const leadErrors = trackPageErrors(lead);

  await test.step('1. the lead invites from People → Add members; the invitee’s Activity badge counts it, live', async () => {
    await expect(invitee.getByRole('button', { name: /^Activity$/ })).toBeVisible();
    await inviteFromPeople(lead, workspaceId, wsName, inviteeUser.username);
    await expect(invitee.getByRole('button', { name: /^Activity\s*1$/ })).toBeVisible();
  });

  await test.step('2. Activity → Invitations: who invited them to which workspace, pending, with Accept and Decline', async () => {
    await goToInvitations(invitee);
    const entry = entryFor(invitee, wsName);
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText('Workspace invitation');
    await expect(entry).toContainText(`${leadUser.username} invited you to join ${wsName}.`);
    await expect(entry).toContainText('Pending');
    await expect(entry.getByRole('button', { name: `Accept invitation to ${wsName}` })).toBeVisible();
    await expect(entry.getByRole('button', { name: `Decline invitation to ${wsName}` })).toBeVisible();
    await expect(invitee.getByRole('tab', { name: /^Invitations/ })).toHaveText(/^Invitations\s*1$/);
  });

  await test.step('3. inviting again creates no second notification', async () => {
    const again = await apiAs(request, await tokenOf(lead)).post(`/api/workspaces/${workspaceId}/members`, { userIds: [await meId(invitee)] });
    expect(((await again.json()) as { results: { outcome: string }[] }).results[0].outcome).toBe('pending');
    await invitee.reload();
    await expect(entryFor(invitee, wsName)).toHaveCount(1);
  });

  await test.step('4. still there after a reload and after signing out and in again', async () => {
    await invitee.reload();
    await expect(entryFor(invitee, wsName).getByRole('button', { name: `Accept invitation to ${wsName}` })).toBeVisible();
    await signOut(invitee);
    await invitee.waitForURL(/\/login/);
    await logIn(invitee, inviteeUser);
    await invitee.waitForURL(new RegExp(`/${UUID}/`));
    await goToInvitations(invitee);
    await expect(entryFor(invitee, wsName)).toContainText('Pending');
  });

  // A second tab, open on Activity → Invitations while the first one accepts.
  const tab2 = await (await browser.newContext({ storageState: await invitee.context().storageState(), viewport: { width: 1440, height: 900 } })).newPage();
  await tab2.goto(invitee.url());
  await expect(entryFor(tab2, wsName).getByRole('button', { name: `Accept invitation to ${wsName}` })).toBeVisible();

  await test.step('5. accept from the notification: joins exactly that workspace; both tabs show it accepted, with nothing left to answer', async () => {
    await entryFor(invitee, wsName).getByRole('button', { name: `Accept invitation to ${wsName}` }).click();
    await invitee.waitForURL(new RegExp(`/${workspaceId}/c/`));
    // The other tab, live (no reload): accepted, no Accept / Decline, "Open workspace" instead.
    const other = entryFor(tab2, wsName);
    await expect(other).toContainText('Accepted');
    await expect(other.getByRole('button', { name: /invitation to/ })).toHaveCount(0);
    await expect(other.getByRole('button', { name: `Open ${wsName}` })).toBeVisible();
    // Back in the first tab, after a reload too.
    await goToInvitations(invitee);
    await invitee.reload();
    await expect(entryFor(invitee, wsName)).toContainText('Accepted');
    await expect(entryFor(invitee, wsName).getByRole('button', { name: /invitation to/ })).toHaveCount(0);
    await expect(invitee.getByRole('tab', { name: /^Invitations/ })).toHaveText(/^Invitations$/);
    await expect(invitee.getByRole('button', { name: /^Activity$/ })).toBeVisible();
  });

  await test.step('6. exactly one membership, as a Member', async () => {
    const res = await apiAs(request, await tokenOf(lead)).get(`/api/workspaces/${workspaceId}/members?q=${encodeURIComponent(inviteeUser.username)}`);
    const members = ((await res.json()) as { members: { username: string; role: string }[] }).members.filter((m) => m.username === inviteeUser.username);
    expect(members).toHaveLength(1);
    expect(members[0].role).toBe('MEMBER');
  });

  await test.step('7. a Member of the workspace cannot add people: no Add members, and the server refuses', async () => {
    await invitee.goto(`/${workspaceId}/directory?tab=People`);
    await expect(invitee.getByRole('list', { name: 'Workspace members' })).toBeVisible();
    await expect(invitee.getByRole('button', { name: 'Add members' })).toHaveCount(0);
    const refused = await apiAs(request, await tokenOf(invitee)).post(`/api/workspaces/${workspaceId}/members`, { userIds: [await meId(lead)] });
    expect([403, 404]).toContain(refused.status());
    expect((await apiAs(request, await tokenOf(invitee)).get(`/api/workspaces/${workspaceId}/member-candidates?q=`)).status()).not.toBe(200);
  });

  await tab2.context().close();
  expect(inviteeErrors).toEqual([]);
  expect(leadErrors).toEqual([]);
});

test('declined and cancelled invitations update in place and can no longer be answered', async ({ browser, request }) => {
  test.setTimeout(150_000);
  const invitee = await fresh(browser);
  const inviteeUser = newUser('notedecl');
  await signUp(invitee, inviteeUser);
  await invitee.waitForURL(new RegExp(`/${UUID}/`));
  const lead = await fresh(browser);
  await signUp(lead, newUser('notedecllead'));
  const wsName = `Decline ${Date.now().toString(36)}`;
  const workspaceId = await createWorkspace(lead, wsName);
  const leadApi = apiAs(request, await tokenOf(lead));
  const inviteeId = await meId(invitee);

  await leadApi.post(`/api/workspaces/${workspaceId}/members`, { userIds: [inviteeId] });
  await goToInvitations(invitee);

  await test.step('1. decline from the notification: declined, nothing to answer, no membership', async () => {
    await entryFor(invitee, wsName).getByRole('button', { name: `Decline invitation to ${wsName}` }).click();
    await expect(entryFor(invitee, wsName)).toContainText('Declined');
    await expect(entryFor(invitee, wsName).getByRole('button')).toHaveCount(0);
    await expect(invitee.getByRole('button', { name: /^Activity$/ })).toBeVisible();
    const members = (await (await leadApi.get(`/api/workspaces/${workspaceId}/members?q=${encodeURIComponent(inviteeUser.username)}`)).json()) as { members: { username: string }[] };
    expect(members.members.filter((m) => m.username === inviteeUser.username)).toHaveLength(0);
  });

  await test.step('2. a new invitation arrives live as a new pending entry; the lead cancels it; it shows cancelled — also after a reload — and cannot be accepted', async () => {
    await leadApi.post(`/api/workspaces/${workspaceId}/members`, { userIds: [inviteeId] });
    const entries = entryFor(invitee, wsName);
    await expect(entries).toHaveCount(2);
    await expect(entries.first()).toContainText('Pending');
    await expect(entries.nth(1)).toContainText('Declined');

    const pending = ((await (await leadApi.get(`/api/workspaces/${workspaceId}/invitations`)).json()) as { id: string; email: string; state: string }[]).find(
      (inv) => inv.state === 'pending' && inv.email.toLowerCase() === inviteeUser.email.toLowerCase()
    );
    expect(pending, 'the pending invitation').toBeTruthy();
    const revoked = await request.delete(`${API_URL}/api/workspaces/${workspaceId}/invitations/${pending!.id}`, { headers: { Authorization: `Bearer ${await tokenOf(lead)}` } });
    expect(revoked.status()).toBe(200);

    await expect(entries.first()).toContainText('Cancelled');
    await expect(entries.first()).toContainText('The invitation was cancelled.');
    await expect(entries.first().getByRole('button')).toHaveCount(0);
    await invitee.reload();
    await expect(entryFor(invitee, wsName).first()).toContainText('Cancelled');
    await expect(invitee.getByRole('tab', { name: /^Invitations/ })).toHaveText(/^Invitations$/);
    const accept = await apiAs(request, await tokenOf(invitee)).post(`/api/invitations/received/${pending!.id}/accept`);
    expect(accept.status()).toBe(400);
  });
});

test('Add members is one dialog from People, Settings and "Invite your team" — always for the workspace it was opened from', async ({ browser }) => {
  test.setTimeout(180_000);
  const invitee = await fresh(browser);
  const inviteeUser = newUser('noteentry');
  await signUp(invitee, inviteeUser);
  await invitee.waitForURL(new RegExp(`/${UUID}/`));

  const lead = await fresh(browser);
  const errors = trackPageErrors(lead);
  await signUp(lead, newUser('noteentrylead'));
  const firstName = `Alpha ${Date.now().toString(36)}`;
  const firstId = await createWorkspace(lead, firstName);
  const secondName = `Beta ${Date.now().toString(36)}`;
  const secondId = await createWorkspace(lead, secondName);
  const dialog = lead.getByRole('dialog', { name: 'Add members' });
  const close = async () => {
    await dialog.getByRole('button', { name: /^(Close|Cancel)$/ }).click();
    await expect(dialog).toHaveCount(0);
  };

  await test.step('1. "Invite your team" (right after creating a workspace) opens it on Existing users, for that workspace', async () => {
    const candidates = lead.waitForRequest((req) => req.url().includes(`/api/workspaces/${secondId}/member-candidates`));
    await lead.getByRole('button', { name: 'Invite your team' }).click();
    await lead.waitForURL(new RegExp(`/${secondId}/settings\\?tab=members$`));
    await expect(dialog.getByRole('tab', { name: 'Existing users' })).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByRole('tab', { name: 'Invite new people' })).toBeVisible();
    await candidates;
    await expect(dialog).toContainText(`Invite registered colleagues to ${secondName}.`);
    await close();
  });

  await test.step('2. Settings → Members: "Add people" opens it on Existing users, "Add team member" on Invite new people', async () => {
    await lead.goto(`/${firstId}/settings?tab=members`);
    await lead.getByRole('button', { name: 'Add people', exact: true }).click();
    await expect(dialog.getByRole('tab', { name: 'Existing users' })).toHaveAttribute('aria-selected', 'true');
    await expect(dialog).toContainText(`Invite registered colleagues to ${firstName}.`);
    // The other tab is the same dialog: e-mail addresses, role Member.
    await dialog.getByRole('tab', { name: 'Invite new people' }).click();
    await expect(dialog.getByLabel('E-mail addresses')).toBeVisible();
    await expect(dialog.getByLabel('Role')).toHaveValue('Member');
    await close();
    await lead.getByRole('button', { name: 'Add team member' }).click();
    await expect(dialog.getByRole('tab', { name: 'Invite new people' })).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByLabel('E-mail addresses')).toBeFocused();
    await close();
  });

  await test.step('3. People → Add members opens it too; invitations go to the workspace it was opened from', async () => {
    await inviteFromPeople(lead, secondId, secondName, inviteeUser.username);
    // Settings of the other workspace, same person: still invitable there (nothing leaked across workspaces).
    await lead.goto(`/${firstId}/settings?tab=members`);
    await lead.getByRole('button', { name: 'Add people', exact: true }).click();
    await dialog.getByLabel('Search people').fill(inviteeUser.username);
    const box = dialog.getByRole('checkbox', { name: new RegExp(`\\(@${inviteeUser.username}\\)$`) });
    await expect(box).toBeEnabled();
    await box.check();
    await dialog.getByRole('button', { name: 'Send 1 invitation' }).click();
    await lead.getByRole('dialog', { name: `Invite ${inviteeUser.username} to ${firstName}?` }).getByRole('button', { name: 'Send 1 invitation' }).click();
    await expect(dialog.getByRole('status')).toHaveText('1 invitation sent.');
    await close();

    // The invitee has one notification per workspace, each naming its own workspace.
    await goToInvitations(invitee);
    await expect(entryFor(invitee, secondName)).toHaveCount(1);
    await expect(entryFor(invitee, firstName)).toHaveCount(1);
    await expect(invitee.getByRole('tab', { name: /^Invitations/ })).toHaveText(/^Invitations\s*2$/);
  });

  expect(errors).toEqual([]);
});

test('on a phone: Activity → Invitations and its actions fit the screen and are comfortable to tap', async ({ browser, request }) => {
  test.setTimeout(120_000);
  const setup = await fresh(browser);
  const inviteeUser = newUser('notephone');
  await signUp(setup, inviteeUser);
  await setup.waitForURL(new RegExp(`/${UUID}/`));
  const lead = await fresh(browser);
  await signUp(lead, newUser('notephonelead'));
  const wsName = `Phone notes ${Date.now().toString(36)} with a rather long workspace name`;
  const workspaceId = await createWorkspace(lead, wsName);
  await apiAs(request, await tokenOf(lead)).post(`/api/workspaces/${workspaceId}/members`, { userIds: [await meId(setup)] });

  const phone = await (await browser.newContext({ storageState: await setup.context().storageState(), viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true })).newPage();
  // Home (a conversation fills a phone's screen, without the tab bar).
  await phone.goto(`/${new URL(setup.url()).pathname.split('/')[1]}/home`);
  // The tab bar's Activity counts the invitation.
  await phone.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Activity, 1 unread' }).tap();
  await phone.waitForURL(/\/activity/);
  await phone.getByRole('tab', { name: /^Invitations/ }).tap();
  const entry = entryFor(phone, wsName);
  const accept = entry.getByRole('button', { name: `Accept invitation to ${wsName}` });
  const decline = entry.getByRole('button', { name: `Decline invitation to ${wsName}` });
  await expect(accept).toBeInViewport();
  for (const button of [accept, decline]) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const box = (await entry.boundingBox())!;
  expect(box.x >= -0.5 && box.x + box.width <= 375 + 0.5, 'the entry fits the screen').toBe(true);
  await decline.tap();
  await expect(entry).toContainText('Declined');
  await expect(entry.getByRole('button')).toHaveCount(0);
});
