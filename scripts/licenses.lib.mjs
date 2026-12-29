// The parts of licenses.mjs that need neither cargo nor a file, apart from its
// command line so that the tests can import them.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const LICENSE = /^(?:un)?licen[sc]es?(?:[._-].*)?$|^copying(?:[._-].*)?$/i;
const NOTICE = /^(?:copyright|notices?)(?:[._-].*)?$/i;
/** A module named after licenses is not one. */
const CODE = /\.(?:rs|[cm]?[jt]sx?|json|toml|[ch]|cc|cpp|hpp|py|sh|css|go|ya?ml|map|lock)$/i;
/** Folders that no compiler puts into the app. */
const NOT_BUILT = /^(?:tests?|testdata|examples?|benches|scripts|docs?|node_modules|target|\.git)$/;
/** Copies that stay out of the build: dictionaries for tests, and a D-Bus that the system has. */
const UNUSED = { spellbook: "vendor", "libdbus-sys": "vendor" };

/** The files with a license or a notice in a package, relative to its folder. */
export function licenseFiles(name, dir, depth = 4, below = "") {
  const found = [];
  for (const entry of readdirSync(join(dir, below), { withFileTypes: true })) {
    const path = below ? `${below}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (depth > 1 && !NOT_BUILT.test(entry.name) && UNUSED[name] !== path) {
        found.push(...licenseFiles(name, dir, depth - 1, path));
      }
    } else if ((LICENSE.test(entry.name) || NOTICE.test(entry.name)) && !CODE.test(entry.name)) {
      found.push(path);
    }
  }
  return found.sort();
}

/** Whether one of the files is the license of the package itself, and not only of a part. */
export const hasOwnLicense = (files) => files.some((f) => !f.includes("/") && LICENSE.test(f));

/** "name version" for every line of `cargo tree --prefix none --format {p}`. */
export function cratesOfTree(output) {
  const crates = new Set();
  for (const line of output.split(/\r?\n/)) {
    const [, name, version] = /^(\S+) v(\S+)/.exec(line) ?? [];
    if (name) crates.add(`${name} ${version}`);
  }
  return [...crates].sort();
}

// The canvas is for Node, and types leave no trace in the bundle.
const NPM_NOT_SHIPPED = /^(?:@napi-rs\/canvas|@types\/)/;
// Its base styles are part of the stylesheet, although it is a build tool.
const NPM_SHIPPED_TOOL = /^tailwindcss$/;

/** The folders in node_modules whose code ends up in the app. */
export function shippedNpmFolders(lock) {
  return Object.entries(lock.packages)
    .filter(([path, info]) => {
      const name = path.split("node_modules/").pop();
      if (!path || info.link || NPM_NOT_SHIPPED.test(name)) return false;
      return !info.dev || NPM_SHIPPED_TOOL.test(name);
    })
    .map(([path]) => path);
}

/** The texts in scripts/licenses/, with what each folder is for. */
export function keptTexts(dir) {
  const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
  return Object.entries(index).map(([folder, entry]) => ({
    ...entry,
    texts: existsSync(join(dir, folder))
      ? readdirSync(join(dir, folder))
          .sort()
          .map((file) => ({ file, text: readFileSync(join(dir, folder, file), "utf8") }))
      : [],
  }));
}

/**
 * Everything that keeps a package from being shipped lawfully. A package needs
 * a license by name and its text, its own or one of the kept ones.
 */
export function problemsOf(packages, kept) {
  const have = new Set(kept.filter((k) => k.texts.length > 0).flatMap((k) => k.crates ?? []));
  return packages.flatMap(({ name, version, license, files }) => {
    if (!license) return [`${name} ${version} names no license`];
    if (hasOwnLicense(files) || have.has(name)) return [];
    return [`${name} ${version} (${license}) comes without the text of its license`];
  });
}

/**
 * Licenses with terms about the source hold for a part of the app that a reader of
 * the notices should know of, so those have to name the package.
 */
export function unexplained(packages, notices) {
  return packages
    .filter(({ license }) => /GPL|MPL|EPL|CDDL|EUPL/.test(license) && !/\bOR\b|\//.test(license))
    .filter(({ name }) => !notices.includes(`\`${name}\``))
    .map(
      ({ name, version, license }) =>
        `${name} ${version} is under ${license}, and THIRD-PARTY-NOTICES.md does not name it`,
    );
}

const sameText = (text) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** Equal texts once, each with the packages that it belongs to. */
export function groupTexts(entries) {
  const groups = new Map();
  for (const { owner, text } of entries) {
    const key = sameText(text);
    if (!key) continue;
    const group = groups.get(key) ?? { owners: new Set(), text };
    group.owners.add(owner);
    groups.set(key, group);
  }
  return [...groups.values()].map((g) => ({ owners: [...g.owners].sort(), text: g.text }));
}

const wrap = (words, width = 78) => {
  const lines = [""];
  for (const word of words) {
    const last = lines.length - 1;
    if (lines[last] && lines[last].length + 1 + word.length > width) lines.push(word);
    else lines[last] += (lines[last] ? " " : "") + word;
  }
  return lines;
};

const RULE = "=".repeat(78);

/** The file for the installers. */
export function render({ version, target, crates, npm, programs, groups }) {
  const list = (packages) =>
    packages.map((p) => `  ${p.name} ${p.version}  ${p.license}${p.source ? `  ${p.source}` : ""}`);
  return [
    `Licenses of the third-party software in Typeward ${version} (${target})`,
    "",
    ...wrap(
      "Typeward's own license is in LICENSE. THIRD-PARTY-NOTICES.md explains the parts with special terms. This file lists the libraries that are compiled into the app and has the text of every license and notice. The source of a Rust crate is at https://crates.io/crates/NAME/VERSION, that of an npm package at https://www.npmjs.com/package/NAME/v/VERSION.".split(
        " ",
      ),
    ),
    ...(programs.length > 0
      ? ["", RULE, "Programs that come with the app", RULE, "", ...programs.map((p) => `  ${p}`)]
      : []),
    "",
    RULE,
    `Rust crates (${crates.length})`,
    RULE,
    "",
    ...list(crates),
    "",
    RULE,
    `npm packages (${npm.length})`,
    RULE,
    "",
    ...list(npm),
    ...groups.flatMap((g) => [
      "",
      RULE,
      ...wrap(g.owners.join(", ").split(" ")),
      RULE,
      "",
      g.text.replace(/\r\n?/g, "\n").replace(/^\n+/, "").trimEnd(),
    ]),
    "",
  ].join("\n");
}
