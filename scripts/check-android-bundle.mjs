#!/usr/bin/env node
// Checks a signed bundle for Google Play before anybody uploads it. Each of
// these mistakes would otherwise show up in the Play Console at best, and on the
// tablets of the users at worst.
//
//   node scripts/check-android-bundle.mjs <file.aab> <tag or build number>
//
// Needs Java in JAVA_HOME and bundletool, whose .jar is named in BUNDLETOOL.

import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { androidBuild, appVersion } from "./android-version.mjs";

const PACKAGE = "com.typeward.app";
const TARGET_SDK = 36;
/** What Google calls a 16 KB page. Android refuses a library with less on such a device. */
const PAGE = 0x4000;
/** From here on Google Play warns people on mobile data before a download. */
const MAX_DOWNLOAD = 200_000_000;

/**
 * The whole list. A dependency can bring one along without a word, and Google
 * then asks for a declaration, or the listing names something nobody expects.
 */
export const PERMISSIONS = [
  "android.permission.ACCESS_LOCAL_NETWORK",
  "android.permission.INTERNET",
  // AndroidX declares this one for itself. No other app can get it.
  `${PACKAGE}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`,
];

/** The app, and the Typst compiler, which is a program under a library's name. */
const LIBRARIES = ["libtypeward_lib.so", "libtypst_worker.so"];

const SCREENS = {
  smallScreens: "false",
  normalScreens: "false",
  largeScreens: "true",
  xlargeScreens: "true",
  requiresSmallestWidthDp: "600",
};

/** The attributes of every element with that name, without the "android:". */
function elements(manifest, name) {
  const tags = manifest.matchAll(new RegExp(`<${name}(\\s[^>]*?)?/?>`, "g"));
  return [...tags].map(([, attributes = ""]) =>
    Object.fromEntries(
      [...attributes.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, key, value]) => [
        key.replace(/^android:/, ""),
        value,
      ]),
    ),
  );
}

/** What is wrong with the manifest, in words. */
export function manifestProblems(manifest, { version, code }) {
  const problems = [];
  const expect = (what, actual, expected) => {
    if (String(actual) !== String(expected)) {
      problems.push(`${what} is ${actual ?? "missing"}, not ${expected}`);
    }
  };
  const [root = {}] = elements(manifest, "manifest");
  const [sdk = {}] = elements(manifest, "uses-sdk");
  const [screens = {}] = elements(manifest, "supports-screens");
  const [application = {}] = elements(manifest, "application");
  expect("the package name", root.package, PACKAGE);
  expect("the version name", root.versionName, version);
  expect("the version code", root.versionCode, code);
  expect("the target API", sdk.targetSdkVersion, TARGET_SDK);
  for (const [name, value] of Object.entries(SCREENS)) {
    expect(`supports-screens ${name}`, screens[name], value);
  }
  expect("extractNativeLibs", application.extractNativeLibs, "true");
  expect("usesCleartextTraffic", application.usesCleartextTraffic, "false");
  for (const flag of ["debuggable", "testOnly"]) {
    expect(flag, application[flag] ?? "false", "false");
  }

  const asked = elements(manifest, "uses-permission(?:-sdk-(?:23|m))?").map((p) => p.name);
  for (const name of asked.filter((p) => !PERMISSIONS.includes(p))) {
    problems.push(`the app asks for the permission ${name}, which is not on the list`);
  }
  for (const name of PERMISSIONS.filter((p) => !asked.includes(p))) {
    problems.push(`the permission ${name} is missing`);
  }
  for (const { name } of elements(manifest, "service")) {
    problems.push(`the app has the service ${name}, and it should have none`);
  }
  return problems;
}

/** What is wrong with the configuration of the bundle. */
export function configProblems(config) {
  // Without the entry bundletool decides by itself, and leaves the Typst
  // program inside the APK, where Android cannot start it.
  const { enabled = false } = config.optimizations?.uncompressNativeLibraries ?? { enabled: true };
  return enabled ? ["native libraries stay in the APK, so Typst could not start"] : [];
}

/** What is wrong with a library, which is an ELF file. */
export function libraryProblems(name, elf) {
  if (elf.readUInt32BE(0) !== 0x7f454c46 || elf[4] !== 2 || elf[5] !== 1) {
    return [`${name} is not a 64-bit library`];
  }
  /** One of the two tables of headers, by the places of its address and its entry size. */
  const table = (address, entry) => {
    const start = Number(elf.readBigUInt64LE(address));
    const size = elf.readUInt16LE(entry);
    return Array.from({ length: elf.readUInt16LE(entry + 2) }, (_, i) =>
      elf.subarray(start + i * size),
    );
  };
  const problems = [];
  const loads = table(0x20, 0x36).filter((part) => part.readUInt32LE(0) === 1);
  const alignment = Math.min(...loads.map((part) => Number(part.readBigUInt64LE(0x30))));
  if (alignment < PAGE) problems.push(`${name} is made for pages of ${alignment} bytes`);
  if (table(0x28, 0x3a).some((section) => section.readUInt32LE(4) === 2)) {
    problems.push(`${name} still has its symbols, which only make the download larger`);
  }
  return problems;
}

function check(bundle, build) {
  const java = (tool, args) =>
    execFileSync(join(process.env.JAVA_HOME ?? "", "bin", tool), args, {
      encoding: "utf8",
      maxBuffer: 1 << 28,
      stdio: ["ignore", "pipe", "inherit"],
      // bundletool signs with the debug key of this computer when it finds one.
      env: { ...process.env, HOME: work, ANDROID_SDK_HOME: work },
    });
  const bundletool = (...args) =>
    java("java", [`-Duser.home=${work}`, "-jar", resolve(process.env.BUNDLETOOL), ...args]);

  const work = mkdtempSync(join(tmpdir(), "typeward-aab-"));
  try {
    const problems = [];
    // It also leaves with success when a file has no signature at all.
    const signature = java("jarsigner", ["-J-Duser.language=en", "-verify", bundle]);
    if (!/^jar verified\.$/m.test(signature)) problems.push("the bundle is not signed");

    bundletool("validate", `--bundle=${bundle}`);
    problems.push(...manifestProblems(bundletool("dump", "manifest", `--bundle=${bundle}`), build));
    problems.push(...configProblems(JSON.parse(bundletool("dump", "config", `--bundle=${bundle}`))));

    execFileSync(join(process.env.JAVA_HOME, "bin", "jar"), ["xf", bundle, "base/lib"], {
      cwd: work,
    });
    const abis = readdirSync(join(work, "base/lib"));
    if (abis.join() !== "arm64-v8a") problems.push(`the libraries are for ${abis.join(", ")}`);
    const folder = join(work, "base/lib/arm64-v8a");
    const libraries = existsSync(folder) ? readdirSync(folder) : [];
    for (const name of LIBRARIES.filter((l) => !libraries.includes(l))) {
      problems.push(`${name} is missing`);
    }
    for (const name of libraries) {
      problems.push(...libraryProblems(name, readFileSync(join(folder, name))));
    }

    const apks = join(work, "all.apks");
    bundletool("build-apks", `--bundle=${bundle}`, `--output=${apks}`);
    const sizes = bundletool("get-size", "total", `--apks=${apks}`);
    const download = Number(sizes.trim().split(/\s+/).at(-1).split(",").at(-1));
    if (!(download <= MAX_DOWNLOAD)) problems.push(`the download has ${download} bytes`);
    return { problems, download };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [file, request] = process.argv.slice(2);
    if (!file || !request || !process.env.BUNDLETOOL || !process.env.JAVA_HOME) {
      throw new Error(
        "usage: check-android-bundle.mjs <file.aab> <tag or build number>, with JAVA_HOME and BUNDLETOOL set",
      );
    }
    const build = androidBuild(request, appVersion());
    const { problems, download } = check(resolve(file), build);
    const facts = `Typeward ${build.version}, version code ${build.code}: download ${(download / 1e6).toFixed(1)} MB`;
    console.log(facts);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${facts}\n`);
    }
    for (const problem of problems) console.error(`Refused: ${problem}.`);
    if (problems.length > 0) process.exit(1);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
