import { test as base } from '@playwright/test';

export * from '@playwright/test';

/**
 * Every spec imports `test` from here instead of '@playwright/test'.
 *
 * Playwright closes the `context`/`page` fixtures it creates, but not contexts a
 * test opens itself with `browser.newContext()`: the browser is shared by the
 * whole worker, so those stay open until the run ends. Each one is a signed-in
 * app with a live socket and its polling, so by the end of the full suite ~45
 * of them were still running and loading the backend and Vite; that is what
 * made T.36's page loads take ~30 s there while it passed on its own.
 *
 * This closes, after each test, every context that test opened. Tests share
 * sign-ins through `storageState`, never through a context, so nothing a later
 * test needs is closed.
 */
export const test = base.extend<{ closeContextsOpenedByTest: void }>({
  closeContextsOpenedByTest: [
    async ({ browser }, use) => {
      const before = new Set(browser.contexts());
      await use();
      await Promise.all(browser.contexts().filter((context) => !before.has(context)).map((context) => context.close()));
    },
    { auto: true },
  ],
});
