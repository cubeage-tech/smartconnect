import { mergeConfig } from 'vite';
import base from '../vite.config';

/**
 * The Vite dev server Playwright starts for E2E runs (playwright.config.ts):
 * the app's own configuration, with a SEPARATE dependency cache.
 *
 * Vite pre-bundles dependencies into its cache directory and re-bundles them
 * when a page first imports a new one (e.g. the admin console's charts). Two
 * dev servers sharing one cache (`npm run dev` on 5174 and an E2E server)
 * overwrite each other's bundles, a page then loads two copies of React, and
 * hooks fail ("Invalid hook call"). The E2E server therefore never touches
 * node_modules/.vite. The port still comes from the command line.
 */
export default mergeConfig(base, { cacheDir: 'node_modules/.vite-e2e' });
