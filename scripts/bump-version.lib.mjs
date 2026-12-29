// The texts that name the current release, for bump-version.mjs and the test that
// holds them to package.json.
//
// No shebang: vitest cannot import a file that starts with one.

import { readFileSync } from "node:fs";
import { join } from "node:path";

const V = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+?)?`;
const DOWNLOAD = "https://github.com/sokolmarek/typeward/releases/download/";

/**
 * Each pattern takes in only the version, with what stands around it checked and
 * left alone, so a sentence about an older version is never rewritten. `places` is
 * how often it has to be found.
 */
export const CURRENT_RELEASE = [
  {
    file: "README.md",
    patterns: [
      { find: new RegExp(`(?<=^Version )${V}(?= is the current )`, "gm"), places: 1 },
      { find: new RegExp(`(?<=\\]\\(${DOWNLOAD}v)${V}(?=/Typeward[_-])`, "g"), places: 10 },
      { find: new RegExp(`(?<=/Typeward_)${V}(?=_\\w+(?:-setup)?\\.(?:exe|dmg|deb|AppImage)\\))`, "g"), places: 8 },
      // The 1 is the number of the package and not a part of the version.
      { find: new RegExp(`(?<=/Typeward-)${V}(?=-1\\.\\w+\\.rpm\\))`, "g"), places: 2 },
      { find: new RegExp(`(?<=\\[\`Typeward_)${V}(?=_\\w+(?:-setup)?\\.(?:exe|dmg)\`\\])`, "g"), places: 4 },
    ],
  },
  {
    file: ".github/ISSUE_TEMPLATE/bug.yml",
    patterns: [{ find: new RegExp(`(?<=^ +placeholder: ")${V}(?="\\r?$)`, "gm"), places: 1 }],
  },
  {
    file: "docs/src/data/release.json",
    patterns: [{ find: new RegExp(`(?<="version": ")${V}(?=")`, "g"), places: 1 }],
  },
];

/** The versions that a text names as the current release. Stops if one place is gone. */
export function versionsIn(file, text) {
  const entry = CURRENT_RELEASE.find((e) => e.file === file);
  return entry.patterns.flatMap(({ find, places }) => {
    const found = text.match(find) ?? [];
    if (found.length !== places) {
      throw new Error(
        `${file} names the current release in ${found.length} instead of ${places} places that match ${find}. Repair the text, or the pattern in scripts/bump-version.lib.mjs.`,
      );
    }
    return found;
  });
}

/** The text with another version as the current release. */
export function withVersion(file, text, version) {
  const found = versionsIn(file, text);
  const { patterns } = CURRENT_RELEASE.find((e) => e.file === file);
  return {
    text: patterns.reduce((t, { find }) => t.replace(find, () => version), text),
    from: [...new Set(found)].join(", "),
    places: found.length,
  };
}

export const notesFile = (version) => `.github/release-notes/v${version}.md`;

/** Why a release cannot go out with the notes that are there, or null. */
export function notesProblem(root, version) {
  const file = notesFile(version);
  let text = "";
  try {
    text = readFileSync(join(root, file), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return text.trim()
    ? null
    : `write ${file} first. The release page and the update dialog show that text.`;
}
