import { APIResponse, expect, Page, Response, test } from '@playwright/test';

/**
 * Direct access and page refresh on the PRODUCTION build, served the way
 * Vercel serves it (playwright.hosting.config.ts → vercel-static-server.mjs,
 * which applies frontend/vercel.json). Without the SPA fallback every deep
 * link below answered Vercel's "404: NOT_FOUND" page — only "/" loaded.
 *
 * No backend runs: each check is that the host answers with the app (200,
 * HTML, security headers) and the app boots on that URL, including its
 * lazily loaded page chunk — not anything that needs data.
 */

const UUID = '3f1c2a9e-8b7d-4c6e-9a1f-2b3c4d5e6f70';
const ACTIVATION_TOKEN = 'A'.repeat(43); // the shape of a link token; valid nowhere

/** The host answered with the app itself. */
const expectApp = (response: Response | APIResponse | null, label: string) => {
  expect(response, label).not.toBeNull();
  expect(response!.status(), `${label}: status`).toBe(200);
  const headers = response!.headers();
  expect(headers['content-type'], `${label}: content type`).toContain('text/html');
  expect(headers['x-frame-options'], `${label}: X-Frame-Options`).toBe('DENY');
  expect(headers['x-content-type-options'], `${label}: X-Content-Type-Options`).toBe('nosniff');
  expect(headers['referrer-policy'], `${label}: Referrer-Policy`).toBe('strict-origin-when-cross-origin');
};

/** Any build file the page asks for that is not served (e.g. a chunk answered with HTML or 404). */
const watchBuildFiles = (page: Page) => {
  const failed: string[] = [];
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    const type = response.headers()['content-type'] ?? '';
    if (pathname.startsWith('/assets/') && (response.status() !== 200 || type.includes('text/html'))) failed.push(`${pathname} → ${response.status()} ${type}`);
  });
  return failed;
};

const signIn = (page: Page) => page.getByRole('button', { name: 'Sign In' });

/**
 * Records, from the very first paint, whether the sign-in form or a /login
 * address ever appeared — so a brief flash of the login page counts as a
 * failure, not just where the page ends up.
 */
const watchForSignIn = async (page: Page) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __sawSignIn: string[] };
    w.__sawSignIn = [];
    const check = () => {
      if (location.pathname.startsWith('/login')) w.__sawSignIn.push(`url ${location.pathname}`);
      if ([...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Sign In')) w.__sawSignIn.push('form');
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { __sawSignIn: string[] }).__sawSignIn);
};

test.describe('"/" — the public website for a visitor without a session', () => {
  const headline = (page: Page) => page.getByRole('heading', { level: 1, name: 'Connect Your Team. Simplify Your Work.' });

  test('a fresh browser opens the landing page first, with no sign-in flash, and keeps it on refresh', async ({ page }) => {
    const failed = watchBuildFiles(page);
    const sawSignIn = await watchForSignIn(page);
    expectApp(await page.goto('/'), '/');
    await expect(headline(page)).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    expectApp(await page.reload(), '/ refresh');
    await expect(headline(page)).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    expect(await sawSignIn()).toEqual([]);
    expect(failed).toEqual([]);
  });

  test('an in-page address (/#contact) opens the landing page at that section', async ({ page }) => {
    expectApp(await page.goto('/#contact'), '/#contact');
    await expect(headline(page)).toBeAttached();
    await expect(page.locator('#contact')).toBeInViewport();
  });

  test('from the landing page, Log in and Get Started reach their pages and Back returns', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('banner').getByRole('link', { name: 'Log in' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(signIn(page)).toBeVisible();
    await page.goBack();
    await expect(headline(page)).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Get Started Free' }).first().click();
    await expect(page).toHaveURL(/\/signup$/);
  });

  test.describe('with the service worker running', () => {
    test.use({ serviceWorkers: 'allow' });
    test('repeat visits controlled by the service worker still open the landing page', async ({ page }) => {
      await page.goto('/');
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
      const sawSignIn = await watchForSignIn(page);
      await page.reload();
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
      await expect(headline(page)).toBeVisible();
      await expect(page).toHaveURL(/\/$/);
      expect(await sawSignIn()).toEqual([]);
    });
  });
});

test.describe('public pages: open directly, then refresh', () => {
  test('/login', async ({ page }) => {
    const failed = watchBuildFiles(page);
    expectApp(await page.goto('/login'), '/login');
    await expect(signIn(page)).toBeVisible();
    expectApp(await page.reload(), '/login refresh');
    await expect(page).toHaveURL(/\/login$/);
    await expect(signIn(page)).toBeVisible();
    expect(failed).toEqual([]);
  });

  test('/signup', async ({ page }) => {
    expectApp(await page.goto('/signup'), '/signup');
    await expect(page.locator('input[type="email"]').first()).toBeVisible();
    expectApp(await page.reload(), '/signup refresh');
    await expect(page).toHaveURL(/\/signup$/);
    await expect(page.locator('input[type="email"]').first()).toBeVisible();
  });

  test('/activate#token=… (the Team Lead / Member activation link)', async ({ page }) => {
    const failed = watchBuildFiles(page);
    expectApp(await page.goto(`/activate#token=${ACTIVATION_TOKEN}`), '/activate');
    await expect(page.getByRole('heading', { name: 'Activate your SmartConnect account' })).toBeVisible();
    await expect(page).toHaveURL(/\/activate$/); // the page takes the token out of the address bar
    expectApp(await page.reload(), '/activate refresh');
    // By design the token is gone after the first load, so a refresh shows the
    // page's own "incomplete link" notice — the app, not a host 404.
    await expect(page.getByRole('heading', { name: 'This activation link is incomplete' })).toBeVisible();
    expect(failed).toEqual([]);
  });

  test('/reset-password?token=…&id=… (the password-reset link)', async ({ page }) => {
    expectApp(await page.goto(`/reset-password?token=t&id=${UUID}`), '/reset-password');
    await expect(page.getByRole('heading', { name: 'Create a new password' })).toBeVisible();
    expectApp(await page.reload(), '/reset-password refresh');
    await expect(page).toHaveURL(/\/reset-password$/); // the page takes the token out of the address bar
    await expect(page.getByRole('heading', { name: 'Create a new password' })).toBeVisible();
  });

  test('/invite/<token> (the e-mail invitation link)', async ({ page }) => {
    expectApp(await page.goto(`/invite/${UUID}`), '/invite');
    // No backend here, so the invitation lookup fails — shown by the app's own page.
    await expect(page.getByRole('heading', { name: 'Invitation not valid' })).toBeVisible();
    expectApp(await page.reload(), '/invite refresh');
    await expect(page).toHaveURL(new RegExp(`/invite/${UUID}$`));
    await expect(page.getByRole('heading', { name: 'Invitation not valid' })).toBeVisible();
  });

  test('/join-workspace?token=… (the reusable workspace link) hands over to sign-in', async ({ page }) => {
    expectApp(await page.goto('/join-workspace?token=abc'), '/join-workspace');
    await expect(page).toHaveURL(/\/login\?joinToken=abc$/);
    await expect(signIn(page)).toBeVisible();
  });
});

test.describe('signed-in pages: open directly and refresh — the app boots and asks a visitor without a session to sign in', () => {
  for (const path of ['/admin', '/dashboard', '/channels', `/${UUID}/home`, `/${UUID}/c/${UUID}`, `/${UUID}/settings`, `/${UUID}/projects/${UUID}`]) {
    test(path, async ({ page }) => {
      const failed = watchBuildFiles(page);
      expectApp(await page.goto(path), path);
      await expect(page).toHaveURL(/\/login$/);
      await expect(signIn(page)).toBeVisible();
      // A refresh asks the host for the same deep URL again.
      expectApp(await page.goto(path), `${path} refresh`);
      await expect(signIn(page)).toBeVisible();
      expect(failed).toEqual([]);
    });
  }
});

test('an address the app does not have (e.g. /admin/users) opens the public home page for a visitor without a session', async ({ page }) => {
  // The catch-all route sends unknown addresses to "/", which is the landing page when signed out
  // (signed-in people still land in their workspace from there).
  const failed = watchBuildFiles(page);
  expectApp(await page.goto('/admin/users'), '/admin/users');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Connect Your Team. Simplify Your Work.' })).toBeVisible();
  expect(failed).toEqual([]);
});

test('build files are served as themselves; missing files are a real 404, never the HTML page', async ({ page, request }) => {
  await page.goto('/login');
  const entry = await page.locator('script[type="module"][src^="/assets/"]').getAttribute('src');
  const stylesheet = await page.locator('link[rel="stylesheet"][href^="/assets/"]').getAttribute('href');
  const served: [string, string][] = [
    [entry!, 'javascript'],
    [stylesheet!, 'text/css'],
    ['/manifest.webmanifest', 'manifest+json'],
    ['/sw.js', 'javascript'],
    // Branding: favicon, app icon and the logo images the UI shows (derived from the master logo by scripts/generate-brand-assets.mjs).
    ['/icons/favicon-32.png', 'image/png'],
    ['/icons/smartconnect-192.png', 'image/png'],
    ['/brand/smartconnect-logo.png', 'image/png'],
    ['/brand/smartconnect-mark.png', 'image/png'],
  ];
  for (const [path, type] of served) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toContain(type);
  }
  // The previous brand's favicon is gone, and is not answered with the HTML page either.
  for (const path of ['/assets/index-0ld-chunk.js', '/assets/ActivateAccountPage-0ld.js', '/assets/', '/icons/missing.png', '/favicon-old.ico', '/favicon.svg', '/robots.txt']) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
    expect(response.headers()['content-type'] ?? '', path).not.toContain('text/html');
  }
});
