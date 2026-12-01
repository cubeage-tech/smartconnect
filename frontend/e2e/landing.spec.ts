import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { logIn, makeTeamLead, newUser, signOut, signUp, trackPageErrors } from './helpers';

/**
 * The public landing page at "/" (src/pages/landing): reachable without an
 * account, every link and button real, the supplied images in place, and no
 * horizontal overflow from a 320 px phone to a 1920 px screen. Signed-in
 * people still go straight to their workspace from "/".
 */

const HEADLINE = 'Connect Your Team. Simplify Your Work.';
const WIDTHS = [320, 375, 430, 768, 1024, 1440, 1920];

const open = async (page: Page) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: HEADLINE })).toBeVisible();
};

/**
 * The page as a person sees it once it has settled: every scroll-reveal
 * triggered (scrolled through once) and every finite animation or transition
 * finished. Infinite ones (the hero's slow colour drift) are skipped.
 */
const settle = async (page: Page) => {
  await page.evaluate(async () => {
    const step = Math.max(200, innerHeight / 2);
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      scrollTo(0, y);
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    }
    scrollTo(0, 0);
  });
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)))
        .map((animation) => animation.finished.catch(() => undefined))
    )
  );
};

/** Waits for every <img> on the page to finish (lazy ones are asked to load now). */
const loadAllImages = (page: Page) =>
  page.evaluate(async () => {
    for (const img of document.images) img.loading = 'eager';
    await Promise.all(
      [...document.images].map((img) => (img.complete ? null : new Promise((resolve) => img.addEventListener('load', resolve, { once: true }))))
    );
    return [...document.images].map((img) => ({ src: img.getAttribute('src'), loaded: img.complete && img.naturalWidth > 0 }));
  });

test('a signed-out visitor gets the landing page at "/", with its title and link-preview metadata', async ({ page }) => {
  const errors = trackPageErrors(page);
  await open(page);
  await expect(page).toHaveURL(/\/$/);
  await expect(page).toHaveTitle('SmartConnect: team chat, meetings, projects and tasks in one workspace');

  const meta = await page.evaluate(() => {
    const content = (selector: string) => document.querySelector(selector)?.getAttribute('content') ?? null;
    return {
      description: content('meta[name="description"]'),
      ogTitle: content('meta[property="og:title"]'),
      ogDescription: content('meta[property="og:description"]'),
      ogImage: content('meta[property="og:image"]'),
      twitterCard: content('meta[name="twitter:card"]'),
      favicon: document.querySelector('link[rel="icon"]')?.getAttribute('href'),
      jsonLd: JSON.parse(document.querySelector('script[type="application/ld+json"]')?.textContent ?? 'null'),
    };
  });
  expect(meta.description).toContain('team chat, channels, direct messages');
  expect(meta.ogTitle).toBe('SmartConnect — Connect Your Team. Simplify Your Work.');
  expect(meta.ogDescription).toBeTruthy();
  expect(meta.ogImage).toBe('/lapphone.png');
  expect(meta.twitterCard).toBe('summary_large_image');
  expect(meta.favicon).toBe('/icons/favicon-32.png');
  expect(meta.jsonLd).toMatchObject({ '@type': 'Organization', name: 'Smart Software Services Pvt. Ltd.', url: 'https://smartsoftwareservice.com/' });

  // Semantic landmarks.
  await expect(page.getByRole('banner')).toBeVisible();
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByRole('contentinfo')).toBeVisible();
  expect(errors).toEqual([]);
});

test('the supplied images load: logo, product showcase over its background layer, both leaders', async ({ page }) => {
  await open(page);
  const images = await loadAllImages(page);
  for (const src of ['/brand/smartconnect-logo.png', '/lavender-bg.png', '/lapphone.png', '/owner.png', '/coowner.png']) {
    expect(images.filter((img) => img.src === src).length, src).toBeGreaterThan(0);
    expect(images.filter((img) => img.src === src).every((img) => img.loaded), `${src} loaded`).toBe(true);
  }

  // Hero: two separate images. The lavender background (in its own layer) sits behind the
  // product image and around it; neither is stretched; the text column stays on top.
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 });
    // Measure the settled layout, not a frame of the hero's entrance animation.
    await settle(page);
    const layers = await page.locator('.lp-hero').evaluate((heroSection) => {
      const layer = heroSection.querySelector<HTMLElement>('[data-testid="hero-background"]')!;
      const background = layer.querySelector<HTMLImageElement>('img')!;
      const product = heroSection.querySelector<HTMLImageElement>('.lp-hero__product')!;
      const text = heroSection.querySelector<HTMLElement>('.lp-hero__text')!;
      const b = background.getBoundingClientRect();
      const p = product.getBoundingClientRect();
      const t = text.getBoundingClientRect();
      const atTextEnd = document.elementFromPoint(t.right - 3, t.top + t.height / 2);
      return {
        separate: !layer.contains(product) && !product.contains(background),
        layerZ: Number(getComputedStyle(layer).zIndex),
        productZ: Number(getComputedStyle(product).zIndex),
        covers: b.left <= p.left && b.right >= p.right && b.top <= p.top && b.bottom >= p.bottom,
        backgroundRatio: b.width / b.height,
        backgroundNatural: background.naturalWidth / background.naturalHeight,
        productFit: getComputedStyle(product).objectFit,
        productRatio: p.width / p.height,
        productNatural: product.naturalWidth / product.naturalHeight,
        textOnTop: text.contains(atTextEnd),
      };
    });
    expect(layers.separate).toBe(true);
    expect(layers.layerZ, `${width}px: background behind the product`).toBeLessThan(layers.productZ);
    expect(layers.covers, `${width}px: background around the product`).toBe(true);
    expect(Math.abs(layers.backgroundRatio - layers.backgroundNatural), `${width}px: background not stretched`).toBeLessThan(0.01);
    expect(layers.productFit).toBe('contain');
    expect(Math.abs(layers.productRatio - layers.productNatural), `${width}px: product not stretched`).toBeLessThan(0.01);
    expect(layers.textOnTop, `${width}px: the hero text is not covered`).toBe(true);
  }

  // Leadership: same frame for both portraits.
  const frames = await page.locator('.lp-leader__photo').evaluateAll((els) => els.map((el) => [Math.round(el.clientWidth), Math.round(el.clientHeight)]));
  expect(frames).toHaveLength(2);
  expect(frames[0]).toEqual(frames[1]);
  await expect(page.getByText('Mr. Sanjay Wadatkar', { exact: true })).toBeVisible();
  await expect(page.getByText('Founder & CEO', { exact: true })).toBeVisible();
  await expect(page.getByText('Mrs. Vandana Wadatkar', { exact: true })).toBeVisible();
  await expect(page.getByText('Co-Founder & Managing Director', { exact: true })).toBeVisible();
});

test('navigation links scroll to their sections', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const bar = page.getByRole('navigation', { name: 'Main' }).first();
  for (const [label, id] of [
    ['Features', 'features'],
    ['About Us', 'about'],
    ['Contact', 'contact'],
    ['Features', 'features'],
  ] as const) {
    await bar.getByRole('link', { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`#${id}$`));
    // At the top under the bar — or, for the last section, as far as the page goes.
    await expect
      .poll(
        () =>
          page.locator(`#${id}`).evaluate((el) => {
            const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
            return Math.round(el.getBoundingClientRect().top) < 140 || atEnd;
          }),
        { message: `${label} scrolled into place` }
      )
      .toBe(true);
    await expect(page.locator(`#${id}`)).toBeInViewport();
  }
  // The bar stays at the top while scrolling.
  await expect(page.getByRole('banner')).toBeInViewport();
});

test('"Get Started" opens sign-up and "Log in" opens sign-in', async ({ page }) => {
  await open(page);
  await page.getByRole('main').getByRole('link', { name: 'Get Started Free' }).first().click();
  await expect(page).toHaveURL(/\/signup$/);
  await expect(page.getByRole('button', { name: /Create Account/ })).toBeVisible();

  await open(page);
  await page.getByRole('banner').getByRole('link', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible();
});

test('the demo request form validates, then hands the request to the e-mail app without pretending to send it', async ({ page }) => {
  await open(page);
  await page.locator('.lp-hero').getByRole('button', { name: 'Request a Demo' }).click();
  const dialog = page.getByRole('dialog', { name: 'Request a demo' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Full name')).toBeFocused();

  await dialog.getByRole('button', { name: 'Continue in e-mail' }).click();
  await expect(dialog.getByText('Enter your name.')).toBeVisible();
  await expect(dialog.getByText('Enter your work e-mail.')).toBeVisible();
  await expect(dialog.getByText('Enter your company or team name.')).toBeVisible();

  await dialog.getByLabel('Full name').fill('Asha Patil');
  await dialog.getByLabel('Work e-mail').fill('asha@');
  await dialog.getByLabel('Company').fill('Acme Logistics');
  await expect(dialog.getByText('Enter your name.')).toHaveCount(0);
  await expect(dialog.getByText('Enter an e-mail address like name@company.com.')).toBeVisible();
  await dialog.getByLabel('Work e-mail').fill('asha@acme.in');
  await dialog.getByLabel('Team size (optional)').selectOption('11–50');
  await dialog.getByRole('button', { name: 'Continue in e-mail' }).click();

  await expect(dialog.getByRole('status')).toContainText('Your request is ready in your e-mail app');
  await expect(dialog.getByRole('status')).toContainText('It is not sent until you do.');
  const text = await dialog.getByLabel('Your request').inputValue();
  expect(text).toContain('To: hr@smartsoftwareservice.com');
  expect(text).toContain('Subject: SmartConnect demo request: Acme Logistics');
  expect(text).toContain('Team size: 11–50');
  await expect(page).toHaveURL(/\/$/); // the page itself stays put

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.lp-hero').getByRole('button', { name: 'Request a Demo' })).toBeFocused();
});

test('phone: the menu opens and closes, and its links work', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await open(page);
  await expect(page.getByRole('navigation', { name: 'Main' }).first()).toBeHidden();
  const menuButton = page.getByRole('button', { name: 'Open menu' });
  await menuButton.click();
  const menu = page.getByRole('dialog', { name: 'Menu' });
  await expect(menu).toBeVisible();
  await expect(menuButton).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('link', { name: 'Features' })).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(menuButton).toBeFocused();

  await menuButton.click();
  await menu.getByRole('link', { name: 'Contact' }).click();
  await expect(menu).toBeHidden();
  await expect.poll(() => page.locator('#contact').evaluate((el) => Math.round(el.getBoundingClientRect().top))).toBeLessThan(140);

  await menuButton.click();
  await menu.getByRole('link', { name: 'Get Started Free' }).click();
  await expect(page).toHaveURL(/\/signup$/);
});

for (const width of WIDTHS) {
  test(`layout at ${width} px: no horizontal overflow, hero order and touch targets`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 768 ? 800 : 900 });
    await open(page);
    await loadAllImages(page);
    await settle(page);
    const layout = await page.evaluate(() => {
      const de = document.documentElement;
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const title = rect('.lp-hero__title');
      const product = rect('.lp-hero__product');
      const smallTargets = [...document.querySelectorAll<HTMLElement>('.lp-root a, .lp-root button')]
        .filter((el) => !el.closest('dialog') && !el.classList.contains('lp-skip-link') && el.offsetParent !== null)
        .filter((el) => !el.closest('p')) // inline links inside sentences
        .map((el) => ({ label: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30), h: el.getBoundingClientRect().height }))
        .filter((t) => t.h < 44);
      return {
        scrollWidth: de.scrollWidth,
        clientWidth: de.clientWidth,
        product: { left: product.left, right: product.right, width: product.width },
        titleBottom: title.bottom,
        titleRight: title.right,
        productTop: product.top,
        smallTargets,
      };
    });
    expect(layout.scrollWidth, 'no horizontal scrolling').toBeLessThanOrEqual(layout.clientWidth);
    expect(layout.product.left).toBeGreaterThanOrEqual(0);
    expect(layout.product.right).toBeLessThanOrEqual(layout.clientWidth);
    expect(layout.product.width).toBeGreaterThan(Math.min(width - 40, 600));
    // Centred hero at every width: headline and buttons first, the product below them.
    expect(layout.productTop, 'text and buttons come first').toBeGreaterThan(layout.titleBottom);
    expect(layout.smallTargets, 'links and buttons are at least 44 px tall').toEqual([]);
  });
}

for (const [width, height] of [
  [1470, 923],
  [1280, 720],
  [1920, 1080],
] as const) {
  test(`desktop ${width}×${height}: the first screen holds the whole hero — headline, actions and the complete product`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    await loadAllImages(page);
    await settle(page);
    const fit = await page.evaluate(() => {
      const product = document.querySelector('.lp-hero__product')!.getBoundingClientRect();
      const logo = document.querySelector('.lp-nav__brand .lp-logo')!.getBoundingClientRect();
      const demo = [...document.querySelectorAll('.lp-hero button')].find((b) => b.textContent === 'Request a Demo')!.getBoundingClientRect();
      return { productTop: product.top, productBottom: product.bottom, productWidth: product.width, demoBottom: demo.bottom, logoHeight: logo.height, vh: innerHeight };
    });
    expect(fit.productBottom, 'the laptop and phone end inside the window').toBeLessThanOrEqual(fit.vh);
    expect(fit.productTop, 'the product starts below the actions').toBeGreaterThan(fit.demoBottom);
    expect(fit.productWidth, 'and is still a large visual').toBeGreaterThan(560);
    expect(fit.logoHeight, 'logo size in the nav').toBeGreaterThanOrEqual(40);
  });
}

const WORKSPACE_URL = /\/[0-9a-f-]{36}\//;

test('a signed-in Member still goes from "/" straight into their workspace, also after a refresh', async ({ page }) => {
  await signUp(page, newUser('landing'));
  await page.waitForURL(WORKSPACE_URL);
  await page.goto('/');
  await page.waitForURL(WORKSPACE_URL);
  await expect(page.getByRole('heading', { level: 1, name: HEADLINE })).toHaveCount(0);
  await page.reload();
  await expect(page).toHaveURL(WORKSPACE_URL);
});

test('a signed-in Team Lead goes from "/" into their workspace', async ({ page }) => {
  const lead = newUser('landinglead');
  await signUp(page, lead);
  await page.waitForURL(WORKSPACE_URL);
  makeTeamLead(lead.email);
  await page.goto('/');
  await page.waitForURL(WORKSPACE_URL);
  await expect(page.getByRole('heading', { level: 1, name: HEADLINE })).toHaveCount(0);
});

test('a signed-in administrator goes from "/" to the admin console', async ({ page }) => {
  const DB = process.env.E2E_DATABASE_URL ?? '';
  if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error('Refusing to touch a non-local database.');
  const admin = newUser('landingadmin');
  execFileSync(process.env.E2E_PSQL ?? 'psql', [DB, '-v', 'ON_ERROR_STOP=1', '-qtA', '-v', `username=${admin.username}`, '-v', `email=${admin.email}`, '-v', `password=${admin.password}`], {
    input:
      `CREATE EXTENSION IF NOT EXISTS pgcrypto;\n` +
      `INSERT INTO "User" (id, username, email, password, role, "updatedAt") ` +
      `VALUES (gen_random_uuid()::text, :'username', :'email', crypt(:'password', gen_salt('bf', 12)), 'ADMIN', now());\n`,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  await page.goto('/admin/login');
  await page.getByLabel('Administrator e-mail').fill(admin.email);
  await page.locator('input[type="password"]').fill(admin.password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/admin$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { level: 1, name: HEADLINE })).toHaveCount(0);
});

test('after signing out, "/" is the landing page again and protected addresses still ask to sign in', async ({ page }) => {
  const user = newUser('landingout');
  await signUp(page, user);
  await page.waitForURL(WORKSPACE_URL);
  const workspaceUrl = page.url();
  await signOut(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: HEADLINE })).toBeVisible();
  await page.goto(workspaceUrl);
  await expect(page).toHaveURL(/\/login$/);
  // And signing in again from there works.
  await logIn(page, user);
  await page.waitForURL(WORKSPACE_URL);
});
