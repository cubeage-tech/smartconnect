import { Browser, expect, Page, test } from './fixtures';
import { newUser, signUp } from './helpers';

/**
 * The shared Modal in a real browser at 320, 375, 768, 1024 and 1440px, with
 * real dialogs (local throwaway database, local test account):
 *  - "Call & notification sounds": three footer buttons and long content,
 *  - "Profile & preferences": two footer buttons (plain <button>s).
 * Checked: the 44×44 close target (never clipped), the dialog inside the
 * viewport, no page overflow, footer wrapping / order / touch height,
 * compact right-aligned desktop footer, body-only scrolling with the page
 * locked behind, the keyboard focus ring (contrast in light and dark), the
 * focus trap and Escape. Layout checks are soft: a failing run lists every
 * defect, not just the first.
 */

/** Optional: MODAL_SHOTS=<dir> saves a screenshot of each dialog at each width (visual evidence). */
const SHOTS = process.env.MODAL_SHOTS;

type Vp = { width: number; height: number; touch: boolean };
const VIEWPORTS: Vp[] = [
  { width: 320, height: 568, touch: true },
  { width: 375, height: 812, touch: true },
  { width: 768, height: 1024, touch: true },
  { width: 1024, height: 768, touch: true },
  { width: 1440, height: 900, touch: false },
];
type Box = { top: number; bottom: number; left: number; right: number; width: number; height: number };
type Geometry = {
  vw: number;
  vh: number;
  pageOverflowX: number;
  pageScrollTop: number;
  htmlOverflow: string;
  dialog: Box;
  close: Box;
  footer: Box | null;
  buttons: (Box & { label: string })[];
  body: { scrollHeight: number; clientHeight: number; scrollTop: number };
};

const geometry = (page: Page): Promise<Geometry> =>
  page.evaluate(() => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const dialog = document.querySelector('[role=dialog]')!;
    // The shell is header / body / footer (data attributes since the fix; position before it).
    const footer = dialog.querySelector('[data-modal-footer]') ?? (dialog.children.length > 2 ? dialog.children[2] : null);
    const body = (dialog.querySelector('[data-modal-body]') ?? dialog.children[1]) as HTMLElement;
    return {
      vw: document.documentElement.clientWidth,
      vh: window.innerHeight,
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      pageScrollTop: document.scrollingElement!.scrollTop,
      htmlOverflow: document.documentElement.style.overflow,
      dialog: box(dialog),
      close: box(dialog.querySelector('[data-modal-close]')!),
      footer: footer ? box(footer) : null,
      buttons: footer ? Array.from(footer.querySelectorAll('button')).map((b) => ({ ...box(b), label: (b.textContent ?? '').trim() })) : [],
      body: { scrollHeight: body.scrollHeight, clientHeight: body.clientHeight, scrollTop: body.scrollTop },
    };
  });

const inside = (inner: Box, outer: { left: number; right: number; top: number; bottom: number }, slack = 0.5) =>
  inner.left >= outer.left - slack && inner.right <= outer.right + slack && inner.top >= outer.top - slack && inner.bottom <= outer.bottom + slack;
/** Footer rows are centre-aligned (items-center): buttons of slightly different heights share a row. */
const rowOf = (b: Box) => Math.round((b.top + b.bottom) / 2);
const overlap = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

/** WCAG relative luminance contrast of two CSS rgb()/rgba() colours. */
const contrast = (c1: string, c2: string) => {
  const lum = (c: string) => {
    const [r, g, b] = (c.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [lum(c1), lum(c2)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
};

const DIALOGS = {
  sounds: { item: 'Call & notification sounds', ready: 'Audio calls' },
  profile: { item: 'Profile & preferences', ready: 'Read receipts' },
} as const;

const openDialog = async (page: Page, ws: string, which: keyof typeof DIALOGS) => {
  await page.goto(`/${ws}/home`);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: DIALOGS[which].item }).click();
  const dialog = page.getByRole('dialog', { name: DIALOGS[which].item });
  await expect(dialog.getByText(DIALOGS[which].ready, { exact: true })).toBeVisible();
  await page.waitForTimeout(250); // entrance animation
  return dialog;
};

let ws = '';
let storage: Awaited<ReturnType<import('@playwright/test').BrowserContext['storageState']>>;

const pageAt = async (browser: Browser, vp: Vp, theme?: 'light' | 'dark') => {
  const context = await browser.newContext({
    storageState: storage,
    viewport: { width: vp.width, height: vp.height },
    ...(vp.touch ? { hasTouch: true, isMobile: true } : {}),
  });
  if (theme) await context.addInitScript((t) => localStorage.setItem('smartconnect:theme', t), theme);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { page, errors, close: () => context.close() };
};

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await signUp(page, newUser('modal'));
  await page.waitForURL(/\/[0-9a-f-]{36}\//);
  ws = new URL(page.url()).pathname.split('/')[1];
  storage = await context.storageState();
  await context.close();
});

for (const vp of VIEWPORTS) {
  test(`${vp.width}px: close target, dialog inside the viewport, footer layout, body-only scrolling`, async ({ browser }) => {
    const { page, errors, close } = await pageAt(browser, vp);
    const narrow = vp.width < 640; // the bottom-sheet layout

    for (const which of ['sounds', 'profile'] as const) {
      await openDialog(page, ws, which);
      const g = await geometry(page);
      const where = `${vp.width}px ${which}`;
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${vp.width}-${which}.png` });
      const viewport = { left: 0, top: 0, right: g.vw, bottom: g.vh };

      expect.soft(g.pageOverflowX, `${where}: page horizontal overflow`).toBeLessThanOrEqual(0);
      expect.soft(inside(g.dialog, viewport), `${where}: dialog inside the viewport ${JSON.stringify(g.dialog)}`).toBeTruthy();
      // The close button: at least 44×44, never clipped.
      expect.soft(g.close.width, `${where}: close width`).toBeGreaterThanOrEqual(44);
      expect.soft(g.close.height, `${where}: close height`).toBeGreaterThanOrEqual(44);
      expect.soft(inside(g.close, g.dialog) && inside(g.close, viewport), `${where}: close button clipped`).toBeTruthy();

      // Footer: every button visible, none overlapping, reading order = DOM order.
      expect.soft(g.footer, `${where}: footer`).not.toBeNull();
      const expected = which === 'sounds' ? ['Restore defaults', 'Cancel', 'Save'] : ['Cancel', 'Save'];
      expect.soft(g.buttons.map((b) => b.label)).toEqual(expected);
      for (const b of g.buttons) {
        expect.soft(inside(b, g.footer!) && inside(b, viewport), `${where}: "${b.label}" fully visible ${JSON.stringify(b)}`).toBeTruthy();
        if (vp.touch) expect.soft(b.height, `${where}: "${b.label}" touch height`).toBeGreaterThanOrEqual(44);
      }
      for (let i = 0; i < g.buttons.length; i++)
        for (let j = i + 1; j < g.buttons.length; j++) expect.soft(overlap(g.buttons[i], g.buttons[j]), `${where}: buttons overlap`).toBeFalsy();
      const visualOrder = [...g.buttons].sort((a, b) => rowOf(a) - rowOf(b) || a.left - b.left).map((b) => b.label);
      expect.soft(visualOrder, `${where}: visual order`).toEqual(expected);

      if (narrow) {
        // Phones: the buttons fill their rows (no squeezed, right-hugging cluster).
        const rows = new Map<number, Box[]>();
        for (const b of g.buttons) rows.set(rowOf(b), [...(rows.get(rowOf(b)) ?? []), b]);
        for (const row of rows.values()) {
          const span = Math.max(...row.map((b) => b.right)) - Math.min(...row.map((b) => b.left));
          expect.soft(span, `${where}: a footer row fills the width`).toBeGreaterThanOrEqual(g.footer!.width - 40 - 1);
        }
        if (which === 'profile') expect.soft(rows.size, `${where}: two buttons share one row`).toBe(1);
      }
      if (vp.width === 1440) {
        // Desktop: one compact row; actions at the end, "Restore defaults" at the start.
        expect.soft(new Set(g.buttons.map(rowOf)).size, `${where}: one row`).toBe(1);
        const last = g.buttons[g.buttons.length - 1];
        expect.soft(Math.abs(g.footer!.right - 20 - last.right), `${where}: right-aligned`).toBeLessThanOrEqual(1);
        for (const b of g.buttons) expect.soft(b.width, `${where}: "${b.label}" is not full width`).toBeLessThan(g.footer!.width / 2);
        if (which === 'sounds') expect.soft(Math.abs(g.buttons[0].left - (g.footer!.left + 20)), `${where}: Restore at the start`).toBeLessThanOrEqual(1);
      }

      // Long content: only the body scrolls; header and footer stay; the page behind stays put.
      expect.soft(g.htmlOverflow, `${where}: page scroll locked`).toBe('hidden');
      if (g.body.scrollHeight > g.body.clientHeight + 1) {
        await page.evaluate(() => {
          const d = document.querySelector('[role=dialog]')!;
          const body = (d.querySelector('[data-modal-body]') ?? d.children[1]) as HTMLElement;
          body.scrollTo({ top: body.scrollHeight });
        });
        await page.mouse.wheel(0, 2000); // a fling past the end must not reach the page
        await page.waitForTimeout(150);
        const after = await geometry(page);
        expect.soft(after.body.scrollTop, `${where}: body scrolled`).toBeGreaterThan(0);
        expect.soft(after.pageScrollTop, `${where}: page behind did not scroll`).toBe(0);
        expect.soft(inside(after.footer!, viewport) && inside(after.close, viewport), `${where}: header and footer still on screen`).toBeTruthy();
      } else {
        expect.soft(which === 'sounds' && vp.width <= 375, `${where}: sound settings should need scrolling on a small phone`).toBeFalsy();
      }

      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect.soft(await page.evaluate(() => document.documentElement.style.overflow), `${where}: page scroll restored`).toBe('');
    }
    expect.soft(errors).toEqual([]);
    await close();
  });
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [375, 1440]) {
    test(`keyboard: visible focus ring (${theme}, ${width}px), focus stays inside, Escape closes`, async ({ browser }) => {
      const vp = VIEWPORTS.find((v) => v.width === width)!;
      const { page, close } = await pageAt(browser, vp, theme);
      const dialog = await openDialog(page, ws, 'profile');
      // Keyboard focus to the close button: Shift+Tab from the first field (the close button precedes it).
      for (let i = 0; i < 12 && !(await dialog.getByRole('button', { name: 'Close dialog' }).evaluate((b) => b === document.activeElement)); i++) {
        await page.keyboard.press('Shift+Tab');
      }
      const ring = await page.evaluate(() => {
        const b = document.activeElement as HTMLElement;
        const s = getComputedStyle(b);
        let bg = 'rgb(255, 255, 255)';
        for (let el: HTMLElement | null = b; el; el = el.parentElement) {
          const c = getComputedStyle(el).backgroundColor;
          if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) {
            bg = c;
            break;
          }
        }
        return { label: b.getAttribute('aria-label'), focusVisible: b.matches(':focus-visible'), style: s.outlineStyle, width: parseFloat(s.outlineWidth), offset: parseFloat(s.outlineOffset), color: s.outlineColor, bg };
      });
      expect(ring.label).toBe('Close dialog');
      expect(ring.focusVisible).toBe(true);
      expect(ring.style).not.toBe('none');
      expect(ring.width).toBeGreaterThanOrEqual(2);
      expect(ring.offset).toBeGreaterThanOrEqual(1);
      expect(contrast(ring.color, ring.bg), `${theme}: ring ${ring.color} on ${ring.bg}`).toBeGreaterThanOrEqual(3);
      // A mouse click does not leave a keyboard ring behind elsewhere; Tab never leaves the dialog.
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press('Tab');
        expect(await dialog.evaluate((d) => d.contains(document.activeElement)), `Tab ${i + 1} stayed inside`).toBe(true);
      }
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press('Shift+Tab');
        expect(await dialog.evaluate((d) => d.contains(document.activeElement)), `Shift+Tab ${i + 1} stayed inside`).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await close();
    });
  }
}
