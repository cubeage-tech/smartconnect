import { expect, test } from '@playwright/test';

/**
 * The installable app (T.39) on the PRODUCTION build, served the way Vercel
 * serves it: the manifest and its icons, the service worker, and Chromium's
 * own installability check (DevTools `Page.getInstallabilityErrors` — the
 * criteria behind the browser's "Install app" prompt).
 *
 * What a browser automation cannot do: accept the install prompt and launch the
 * installed app, or check iOS "Add to Home Screen" (Safari). Those are manual,
 * on real devices.
 */

/** Width and height from a PNG's IHDR chunk. */
const pngSize = (bytes: Buffer) => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });

type ManifestIcon = { src: string; sizes: string; type: string; purpose?: string };

test('the web app manifest is served, complete, and every icon is a PNG of its stated size', async ({ page, request }) => {
  await page.goto('/login');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(href).toBe('/manifest.webmanifest');
  const response = await request.get(href!);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('application/manifest+json');
  const manifest = await response.json();
  expect(manifest).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone', name: expect.any(String), short_name: expect.any(String) });
  expect(manifest.short_name.length, 'short_name fits under a home-screen icon').toBeLessThanOrEqual(12);
  expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);

  const icons: ManifestIcon[] = manifest.icons;
  for (const [size, purpose] of [['192x192', 'any'], ['512x512', 'any'], ['192x192', 'maskable'], ['512x512', 'maskable']]) {
    expect(icons.some((i) => i.sizes === size && (i.purpose ?? 'any').split(' ').includes(purpose)), `${purpose} icon ${size}`).toBe(true);
  }
  for (const icon of icons) {
    const file = await request.get(icon.src);
    expect(file.status(), icon.src).toBe(200);
    expect(file.headers()['content-type'], icon.src).toBe('image/png');
    const [w, h] = icon.sizes.split('x').map(Number);
    expect(pngSize(await file.body()), icon.src).toEqual({ width: w, height: h });
  }

  // iOS home screen: its own icon and standalone meta tags (Safari ignores most of the manifest).
  const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  const appleIcon = await request.get(apple!);
  expect(appleIcon.status()).toBe(200);
  expect(pngSize(await appleIcon.body())).toEqual({ width: 180, height: 180 });
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
});

test.describe('with the service worker running', () => {
  // The hosting config blocks service workers so every navigation reaches the host; these checks need it.
  test.use({ serviceWorkers: 'allow' });

  test('the service worker installs and controls the page; Chromium reports the app installable; pages are never cached', async ({ page, context }) => {
    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await page.reload();
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null)).toMatch(/\/sw\.js$/);

    const cdp = await context.newCDPSession(page);
    const { errors, url } = (await cdp.send('Page.getAppManifest')) as { errors: { message: string; critical: number }[]; url: string };
    expect(url).toMatch(/\/manifest\.webmanifest$/);
    expect(errors, 'manifest parse errors').toEqual([]);
    const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors')) as { installabilityErrors: { errorId: string }[] };
    expect(installabilityErrors.map((e) => e.errorId), 'installability errors').toEqual([]);

    // Static build files are cached for repeat loads; the page itself (and so the app's data) never is.
    const cached = await page.evaluate(async () => {
      const keys = await caches.keys();
      const urls: string[] = [];
      for (const key of keys) for (const req of await (await caches.open(key)).keys()) urls.push(new URL(req.url).pathname);
      return urls;
    });
    expect(cached.length, 'build files cached').toBeGreaterThan(0);
    expect(cached.every((path) => /^\/(assets|icons)\//.test(path)), `only /assets and /icons are cached: ${cached.join(', ')}`).toBe(true);
  });
});
