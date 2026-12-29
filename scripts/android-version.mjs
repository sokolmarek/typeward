#!/usr/bin/env node
// The version code of an upload to Google Play. Play takes every code only once
// and only a higher one than before, so one version needs room for several
// uploads: (major*1000000 + minor*1000 + patch)*100 + build, build from 1 to 99.
//
//   node scripts/android-version.mjs android-v0.2.0-1   the tag of a release
//   node scripts/android-version.mjs 1                  the build number alone
//
// Writes the code into a file for the Tauri CLI:
//
//   npm run tauri android build -- --aab --target aarch64 --ci --config src-tauri/gen/android/build/version.conf.json
//
// A build without that file keeps the smaller code that Tauri works out itself.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = "src-tauri/gen/android/build/version.conf.json";

/** The highest one that Google Play accepts. */
const MAX_CODE = 2_100_000_000;

export function versionCode(version, build) {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
  if (!parts) throw new Error(`Version ${version} is not x.y.z. A test version has no code of its own.`);
  const [major, minor, patch] = parts;
  if (minor > 999 || patch > 999) throw new Error(`Version ${version} has a part above 999.`);
  if (!Number.isInteger(build) || build < 1 || build > 99) {
    throw new Error(`The build number has to be from 1 to 99, not ${build}.`);
  }
  const code = (major * 1_000_000 + minor * 1000 + patch) * 100 + build;
  if (code > MAX_CODE) throw new Error(`Google Play accepts no version code above ${MAX_CODE}.`);
  return code;
}

/** The build that a tag or a build number asks for, when it fits the version of the app. */
export function androidBuild(request, appVersion) {
  const [, tagged, number] = /^(?:android-v(.+)-)?([1-9]\d?)$/.exec(request) ?? [];
  if (!number) {
    throw new Error(`"${request}" is neither a tag like android-v${appVersion}-1 nor a build number.`);
  }
  if (tagged !== undefined && tagged !== appVersion) {
    throw new Error(`Tag ${request} does not fit package.json, which has version ${appVersion}.`);
  }
  const build = Number(number);
  return { version: appVersion, build, code: versionCode(appVersion, build) };
}

export const appVersion = () =>
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { version, build, code } = androidBuild(process.argv[2] ?? "", appVersion());
    const file = join(root, CONFIG);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ bundle: { android: { versionCode: code } } }));
    console.log(`Typeward ${version}, build ${build}: version code ${code}, in ${CONFIG}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
