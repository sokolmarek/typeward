#!/usr/bin/env node
// Writes the license files that go into the installers.
//
//   npm run licenses                        for the system this runs on
//   npm run licenses -- --target <triple>   for another one
//   npm run licenses -- --check             look for missing texts on every
//                                           system at once and write nothing
//
// The result is src-tauri/resources/licenses/: LICENSE, THIRD-PARTY-NOTICES.md,
// and THIRD-PARTY-LICENSES.txt with the texts of every Rust crate and npm
// package in the app. It needs `npm ci`, and cargo, which downloads no more
// crates than the build does.
//
// A package without a license, or without its text, stops it. Some crates leave
// the text out of what they publish; for those it is in scripts/licenses/, one
// folder per project, and index.json there says which crates it is for.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  cratesOfTree,
  groupTexts,
  keptTexts,
  licenseFiles,
  problemsOf,
  render,
  shippedNpmFolders,
  unexplained,
} from "./licenses.lib.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(repoRoot, "src-tauri", "resources", "licenses");
const ALL_TARGETS = [
  "x86_64-pc-windows-msvc",
  "aarch64-pc-windows-msvc",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
  "aarch64-linux-android",
  "aarch64-apple-ios",
];
// These builds have no Tectonic, see src-tauri/tauri.no-tectonic.conf.json.
const WITHOUT_TECTONIC = /^aarch64-(?:pc-windows|unknown-linux)|android|ios/;

const run = (program, args) =>
  execFileSync(program, args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "inherit"],
  });

const host = () => /^host: (\S+)$/m.exec(run("rustc", ["-vV"]))[1];

/** Every crate that is compiled for one of the targets. */
function crates(targets) {
  const manifest = ["--manifest-path", "src-tauri/Cargo.toml", "--locked"];
  // Procedural macros are built for the host, whose crates the target may lack.
  const platforms = [...new Set([...targets, host()])].flatMap((t) => ["--filter-platform", t]);
  const metadata = JSON.parse(
    run("cargo", ["metadata", ...manifest, "--format-version", "1", ...platforms]),
  );
  const known = new Map(metadata.packages.map((p) => [`${p.name} ${p.version}`, p]));
  // `cargo metadata` lists optional crates that nothing turns on; the tree does not.
  const names = targets.flatMap((target) =>
    cratesOfTree(
      run("cargo", ["tree", ...manifest, "-e", "normal", "--prefix", "none", "--format", "{p}", "--target", target]),
    ),
  );
  return [...new Set(names)]
    .sort()
    .map((name) => known.get(name))
    .filter((p) => p.source !== null)
    .map((p) => ({
      name: p.name,
      version: p.version,
      license: p.license ?? (p.license_file ? `see ${p.license_file}` : ""),
      source: p.repository ?? "",
      dir: dirname(p.manifest_path),
    }));
}

function npmPackages() {
  const lock = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8"));
  return shippedNpmFolders(lock).map((folder) => {
    const dir = join(repoRoot, folder);
    const info = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    return { name: info.name, version: info.version, license: info.license ?? "", source: "", dir };
  });
}

const flag = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const check = process.argv.includes("--check");
const targets = check ? ALL_TARGETS : [flag("--target") ?? process.env.TAURI_ENV_TARGET_TRIPLE ?? host()];

const withFiles = (p) => ({ ...p, files: licenseFiles(p.name, p.dir) });
const rust = crates(targets).map(withFiles);
const npm = npmPackages().map(withFiles);
const kept = keptTexts(join(repoRoot, "scripts", "licenses"));

const problems = [
  ...problemsOf([...rust, ...npm], kept),
  ...unexplained(
    [...rust, ...npm],
    readFileSync(join(repoRoot, "THIRD-PARTY-NOTICES.md"), "utf8"),
  ),
];
if (check) {
  const present = new Set(rust.map((p) => p.name));
  problems.push(
    ...kept
      .flatMap((k) => k.crates ?? [])
      .filter((name) => !present.has(name))
      .map((name) => `scripts/licenses/index.json names ${name}, which is no longer in the app`),
  );
}
if (problems.length > 0) {
  console.error(`licenses: ${problems.length} to repair\n  ${problems.join("\n  ")}`);
  console.error(
    "A missing text goes, from the source of the project, into scripts/licenses/<project>/, with the crate named in scripts/licenses/index.json.",
  );
  process.exit(1);
}
if (check) {
  console.log(`licenses: ${rust.length} crates and ${npm.length} npm packages have their texts.`);
  process.exit(0);
}

const [target] = targets;
const programs = WITHOUT_TECTONIC.test(target) ? [] : kept.filter((k) => k.program);
const shipped = new Set(rust.map((p) => p.name));
const groups = groupTexts([
  ...programs.flatMap((k) => k.texts.map(({ text }) => ({ owner: k.program, text }))),
  ...[...rust, ...npm].flatMap((p) =>
    p.files.map((file) => ({
      owner: `${p.name} ${p.version}`,
      text: readFileSync(join(p.dir, file), "utf8"),
    })),
  ),
  ...kept.flatMap((k) =>
    (k.crates ?? [])
      .filter((name) => shipped.has(name))
      .flatMap((name) => k.texts.map(({ text }) => ({ owner: name, text }))),
  ),
]);

const { version } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
const text = render({
  version,
  target,
  crates: rust,
  npm,
  programs: programs.map((k) => `${k.program}  ${k.source}`),
  groups,
});
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "THIRD-PARTY-LICENSES.txt"), text);
for (const file of ["LICENSE", "THIRD-PARTY-NOTICES.md"]) {
  copyFileSync(join(repoRoot, file), join(outDir, file));
}
console.log(
  `licenses: ${rust.length} crates and ${npm.length} npm packages, ${groups.length} texts, ${Math.round(text.length / 1024)} KB for ${target}.`,
);
