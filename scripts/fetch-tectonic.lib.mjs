// Pure, side-effect-free supply-chain guards for fetch-tectonic.mjs.
//
// Split out of the CLI entry so the test suite can import these without Vitest's
// Rolldown SSR transform choking on the entry's `#!/usr/bin/env node` shebang:
// the transform hoists injected CJS import shims to byte 0, which pushes the
// shebang mid-line, and a `#!` sequence that is not at 1:1 is a parse error.
// This module has no shebang and no import-time side effects, so it transforms
// cleanly and keeps the digest-pinning + host-allowlist regression guards live.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export const TECTONIC_VERSION = "0.17.0";

// Release assets are served from github.com and redirect to GitHub's asset
// CDN. A redirect to anything else is an attack, not a mirror.
export const ALLOWED_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
export const MAX_REDIRECTS = 5;

export const PLATFORMS = {
  // node platform/arch → { triple, archive, ext, exe, archiveSha256, exeSha256 }
  // archiveSha256: the published release asset. exeSha256: the binary inside
  // it, which is what actually lands in src-tauri/binaries (and what the
  // already-present-file check re-verifies).
  "win32:x64": {
    triple: "x86_64-pc-windows-msvc",
    archive: `tectonic-${TECTONIC_VERSION}-x86_64-pc-windows-msvc.zip`,
    ext: "zip",
    exe: "tectonic.exe",
    archiveSha256: "f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f",
    exeSha256: "99ffcfdbf1ebf8bdda9e791942e3d06aedb12463fddc33f07de6f5211c8bf08d",
  },
  // No native Windows/arm64 Tectonic exists upstream — ship the x86_64 build
  // under the aarch64 triple name and let Windows-on-ARM emulation run it. See
  // the header note in fetch-tectonic.mjs. Same archive + digests as win32:x64.
  "win32:arm64": {
    triple: "aarch64-pc-windows-msvc",
    archive: `tectonic-${TECTONIC_VERSION}-x86_64-pc-windows-msvc.zip`,
    ext: "zip",
    exe: "tectonic.exe",
    archiveSha256: "f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f",
    exeSha256: "99ffcfdbf1ebf8bdda9e791942e3d06aedb12463fddc33f07de6f5211c8bf08d",
  },
  "darwin:x64": {
    triple: "x86_64-apple-darwin",
    archive: `tectonic-${TECTONIC_VERSION}-x86_64-apple-darwin.tar.gz`,
    ext: "tar.gz",
    exe: "tectonic",
    archiveSha256: "7c90ef5b6ddb1eb1937e4337add5237b79338e4b9676459fa91187d24d6cdf80",
    exeSha256: "0d888b4cb5607830f33e4ede37e613c1d0b9251644c209ce78ae807c976637e4",
  },
  "darwin:arm64": {
    triple: "aarch64-apple-darwin",
    archive: `tectonic-${TECTONIC_VERSION}-aarch64-apple-darwin.tar.gz`,
    ext: "tar.gz",
    exe: "tectonic",
    archiveSha256: "a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667",
    exeSha256: "b52b5a730e2b0b33087304f7720f649603953f270a6b1c88bb031e1ae01f7f9c",
  },
  "linux:x64": {
    triple: "x86_64-unknown-linux-musl",
    archive: `tectonic-${TECTONIC_VERSION}-x86_64-unknown-linux-musl.tar.gz`,
    ext: "tar.gz",
    exe: "tectonic",
    archiveSha256: "8533d07f9ccbd7a65824b9e0459041bca34af1eb33daba48f59215593753a3b7",
    exeSha256: "a98aa59ad5c1df39a6c9e56cbfc5088f2b11d6c179c0130b97998e4bd46a46da",
  },
};

/** Throws unless `url` is https on an allowlisted host. */
export function assertAllowedUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Refusing to fetch a malformed URL: ${url}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Refusing a non-https URL: ${parsed.protocol}//${parsed.host}`);
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Refusing a redirect to an unexpected host: ${parsed.hostname}. ` +
        `Allowed: ${[...ALLOWED_HOSTS].join(", ")}.`,
    );
  }
  return parsed;
}

export async function sha256File(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}
