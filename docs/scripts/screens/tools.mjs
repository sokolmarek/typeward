// What the capture scripts take from outside: where the app is served, where
// the raw captures go, and the browser driver, which is not a dependency here.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const OUT = process.env.CAPTURE_OUT ?? join(HERE, 'out');
export const APP = process.env.CAPTURE_URL ?? 'http://localhost:1420';

// Loaded with require, because an import ignores NODE_PATH, and that is how a
// tool that is installed outside the repository is found.
const require = createRequire(import.meta.url);

export function tool(...names) {
  for (const name of names) {
    try {
      return require(name);
    } catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e;
    }
  }
  throw new Error(`${names.join(' or ')} is not installed. See README.md.`);
}

// CAPTURE_CHANNEL=msedge or chrome drives the installed browser.
export const launch = (args = []) =>
  tool('playwright', 'playwright-core').chromium.launch({
    channel: process.env.CAPTURE_CHANNEL,
    args,
  });
