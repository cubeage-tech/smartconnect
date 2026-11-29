import { Browser, expect, Page, test } from './fixtures';
import { createWorkspace, newUser, signUp, trackPageErrors } from './helpers';

/**
 * Workspace member discovery & invitations, end to end in real Chromium
 * against the real API and a LOCAL throwaway database:
 *  a Team Lead creates a workspace → "Add members" (offered right away) →
 *  browses / searches the registered people → selects two → Send invitations;
 *  each invitee is told live ("<inviter> invited you to join <workspace>."),
 *  one accepts — joining exactly that workspace, shown under "Shared with me",
 *  switching to it without a reload, in every open tab — and one declines;
 *  the Team Lead hears both answers and sees the new member live.
 */
const fresh = async (browser: Browser, width = 1440, height = 900) => (await browser.newContext({ viewport: { width, height } })).newPage();
const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });
const markNoReload = (page: Page) => page.evaluate(() => ((window as unknown as { __sameDocument?: boolean }).__sameDocument = true));
const stillSameDocument = (page: Page) => page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true);

test('Team Lead creates a workspace, adds members from the registered people, invitees accept or decline, the workspace appears under Shared with me', async ({ browser }) => {
  test.setTimeout(180_000);
  const ada = await fresh(browser);
  const adaUser = newUser('discada');
  await signUp(ada, adaUser);
  await ada.waitForURL(/\/[0-9a-f-]{36}\//);
  const bee = await fresh(browser);
  const beeUser = newUser('discbee');
  await signUp(bee, beeUser);
  await bee.waitForURL(/\/[0-9a-f-]{36}\//);
  const adaErrors = trackPageErrors(ada);

  const lead = await fresh(browser);
  const leadErrors = trackPageErrors(lead);
  const leadUser = newUser('disclead');
  await signUp(lead, leadUser);
  const wsName = `Launch ${Date.now().toString(36)}`;
  const workspaceId = await createWorkspace(lead, wsName);

  await test.step('1. right after creating it, "Invite your team" opens Add members on Existing users, with the registered people listed', async () => {
    await lead.getByRole('button', { name: 'Invite your team' }).click();
    await lead.waitForURL(new RegExp(`/${workspaceId}/settings\\?tab=members$`));
    const dialog = lead.getByRole('dialog', { name: 'Add members' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('tab', { name: 'Existing users' })).toHaveAttribute('aria-selected', 'true');
    // Listed before typing anything; the lead never appears.
    await expect(dialog.getByRole('list', { name: 'Registered people' }).getByRole('checkbox').first()).toBeVisible();
    await dialog.getByLabel('Search people').fill(leadUser.username);
    await expect(dialog.getByText('No one found')).toBeVisible();
  });

  await test.step('2. select two people across searches and send the invitations in one go', async () => {
    const dialog = lead.getByRole('dialog', { name: 'Add members' });
    const search = dialog.getByLabel('Search people');
    await search.fill(adaUser.username);
    await dialog.getByRole('checkbox', { name: new RegExp(`\\(@${adaUser.username}\\)$`) }).check();
    await search.fill(beeUser.username);
    await dialog.getByRole('checkbox', { name: new RegExp(`\\(@${beeUser.username}\\)$`) }).check();
    await expect(dialog.getByText('2 selected')).toBeVisible();
    await dialog.getByRole('button', { name: 'Send 2 invitations' }).click();
    // Nothing goes out before the lead confirms; the confirmation names both.
    const confirmation = lead.getByRole('dialog', { name: `Invite 2 people to ${wsName}?` });
    await expect(confirmation.getByRole('list', { name: 'Invitations to send' }).getByRole('listitem')).toHaveCount(2);
    await confirmation.getByRole('button', { name: 'Send 2 invitations' }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(dialog.getByRole('status')).toHaveText('2 invitations sent.');
    // Now marked as pending, and not selectable again (no duplicate invitation).
    await search.fill(adaUser.username);
    const adaBox = dialog.getByRole('checkbox', { name: new RegExp(`\\(@${adaUser.username}\\)$`) });
    await expect(adaBox).toBeDisabled();
    await expect(dialog.getByRole('listitem').filter({ hasText: `@${adaUser.username}` })).toContainText(/Invitation (sent|pending)/);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  });

  // A second tab of Ada's, open on another workspace while she accepts in the first.
  const adaTab2 = await (await browser.newContext({ storageState: await ada.context().storageState(), viewport: { width: 1440, height: 900 } })).newPage();
  await adaTab2.goto(ada.url());
  await expect(rail(adaTab2)).toBeVisible();
  await markNoReload(adaTab2);

  await test.step('3. the invitee is told live and accepts: exactly that workspace, under "Shared with me", no reload anywhere', async () => {
    await markNoReload(ada);
    const toast = ada.getByText(`${leadUser.username} invited you to join`);
    await expect(toast).toBeVisible();
    await expect(toast).toContainText(`${leadUser.username} invited you to join ${wsName}.`);
    await ada.getByRole('button', { name: 'View' }).click();
    const invitations = ada.getByRole('dialog', { name: 'Workspace invitations' });
    await expect(invitations).toContainText(`${leadUser.username} invited you to join ${wsName}.`);
    await invitations.getByRole('button', { name: `Accept invitation to ${wsName}` }).click();
    await ada.waitForURL(new RegExp(`/${workspaceId}/c/`));
    const shared = rail(ada).getByRole('group', { name: 'Shared with me' });
    await expect(shared.getByRole('button', { name: new RegExp(`^${wsName}`) })).toBeVisible();
    expect(await stillSameDocument(ada), 'accepting did not reload the page').toBe(true);

    // Switch away and back from the rail: still the same page (no reload), the right workspace each time.
    const collab = rail(ada).getByRole('group', { name: 'SmartConnect Collab' }).getByRole('button').first();
    await collab.click();
    await ada.waitForURL((url) => !url.pathname.startsWith(`/${workspaceId}`));
    await shared.getByRole('button', { name: new RegExp(`^${wsName}`) }).click();
    await ada.waitForURL(new RegExp(`/${workspaceId}/`));
    expect(await stillSameDocument(ada), 'switching did not reload the page').toBe(true);

    // The other tab got it too, without a reload.
    await expect(rail(adaTab2).getByRole('group', { name: 'Shared with me' }).getByRole('button', { name: new RegExp(`^${wsName}`) })).toBeVisible();
    expect(await stillSameDocument(adaTab2)).toBe(true);
  });

  await test.step('4. the Team Lead hears the answer and sees the new member live', async () => {
    await expect(lead.getByText(`${adaUser.username} accepted your invitation to join ${wsName}.`)).toBeVisible();
    await expect(lead.getByRole('main')).toContainText(adaUser.username);
  });

  await test.step('5. the other invitee declines: no membership, and the Team Lead is told', async () => {
    await expect(bee.getByText(`${leadUser.username} invited you to join ${wsName}.`)).toBeVisible();
    await rail(bee).getByRole('button', { name: /^Workspace invitations/ }).click();
    await bee.getByRole('dialog', { name: 'Workspace invitations' }).getByRole('button', { name: `Decline invitation to ${wsName}` }).click();
    await expect(lead.getByText(`${beeUser.username} declined your invitation to ${wsName}.`)).toBeVisible();
    await expect(rail(bee).getByRole('button', { name: new RegExp(`^${wsName}`) })).toHaveCount(0);
  });

  expect(adaErrors).toEqual([]);
  expect(leadErrors).toEqual([]);
});

test('Add members on a phone: the list scrolls inside the dialog, rows and actions are comfortable to tap, nothing pans sideways', async ({ browser }) => {
  test.setTimeout(120_000);
  const setup = await fresh(browser);
  await signUp(setup, newUser('discphone'));
  const workspaceId = await createWorkspace(setup, `Phone ${Date.now().toString(36)}`);
  const phone = await (await browser.newContext({ storageState: await setup.context().storageState(), viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true })).newPage();
  await phone.goto(`/${workspaceId}/settings?tab=members&add=people`);
  const dialog = phone.getByRole('dialog', { name: 'Add members' });
  await expect(dialog).toBeVisible();
  const boxes = dialog.getByRole('list', { name: 'Registered people' }).getByRole('checkbox');
  await expect(boxes.first()).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const firstRow = dialog.getByRole('list', { name: 'Registered people' }).locator('label').first();
  expect((await firstRow.boundingBox())!.height, 'a row is a comfortable tap').toBeGreaterThanOrEqual(44);
  // Tapping the row (its label) selects the person; the send action is a 44px target on the screen.
  await firstRow.tap();
  await expect(dialog.getByText('1 selected')).toBeVisible();
  const send = dialog.getByRole('button', { name: 'Send 1 invitation' });
  await expect(send).toBeInViewport({ ratio: 1 });
  expect((await send.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The list scrolls inside the dialog, which stays on screen.
  const body = dialog.locator('[data-modal-body]');
  expect(await body.evaluate((el) => getComputedStyle(el).overflowY)).toMatch(/auto|scroll/);
  const d = (await dialog.boundingBox())!;
  expect(d.y >= -0.5 && d.y + d.height <= 667 + 0.5).toBe(true);
});
