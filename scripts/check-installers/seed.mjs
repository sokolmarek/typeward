// What a user of the last version has on the disk before the update: settings
// that are not the default ones, and two projects with a figure, a citation and
// a formula. And the questions that show whether all of it is still there.

import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashTree } from "./lib.mjs";

const templates = resolve(dirname(fileURLToPath(import.meta.url)), "../../src-tauri/resources/templates");

export const SEEDED = [
  { name: "Tea in LaTeX", format: "latex", root: "main.tex", template: "latex/latex-sample" },
  { name: "Tea in Typst", format: "typst", root: "main.typ", template: "typst/typst-sample" },
];

export function seedProjects(projectsRoot) {
  for (const { name, format, root, template } of SEEDED) {
    const dir = join(projectsRoot, name);
    cpSync(join(templates, template), dir, { recursive: true });
    mkdirSync(join(dir, ".typeward"), { recursive: true });
    writeFileSync(
      join(dir, ".typeward", "project.json"),
      JSON.stringify(
        { rootPath: dir, rootFile: root, format, name, deadline: "2027-06-30", tags: ["kept"], integrations: {}, schemaVersion: 1 },
        null,
        2,
      ),
    );
  }
}

/** Values that no version has as its default. */
const CHANGED = {
  theme: "lamplight",
  accent: "emerald-teal",
  onboarded: true,
  // Without autosave, only the shortcut can have saved something.
  editor: { fontSize: 19, tabSize: 8, lineNumbers: false, autosaveEnabled: false },
  profile: { displayName: "Installer Check", affiliation: "Kept over the update" },
  history: { maxVersionsPerFile: 77 },
  // The offer of an update would cover what the pictures are taken of.
  updates: { checkAutomatically: false },
};

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function merge(into, changes) {
  const merged = { ...into };
  for (const [key, value] of Object.entries(changes)) {
    merged[key] = isObject(value) && isObject(merged[key]) ? merge(merged[key], value) : value;
  }
  return merged;
}

export function changeSettings(file, more = {}) {
  const now = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(merge(merge(now, CHANGED), more), null, 2));
}

/** The settings of `before` that `after` lacks or has with another value. */
export function lostSettings(before, after, at = "") {
  return Object.entries(before).flatMap(([key, value]) => {
    const name = at ? `${at}.${key}` : key;
    if (isObject(value)) return isObject(after?.[key]) ? lostSettings(value, after[key], name) : [name];
    return JSON.stringify(after?.[key]) === JSON.stringify(value) ? [] : [name];
  });
}

/** What is on the disk now, to compare with after the update. */
export function remember(settingsFile, projectsRoot) {
  return { settings: JSON.parse(readFileSync(settingsFile, "utf8")), projects: hashTree(projectsRoot) };
}

export function checkKept(checks, when, before, settingsFile, projectsRoot) {
  const lost = existsSync(settingsFile)
    ? lostSettings(before.settings, JSON.parse(readFileSync(settingsFile, "utf8")))
    : ["settings.json itself"];
  checks.check(`${when}: every setting kept its value`, !lost.length, lost.length ? `lost: ${lost.join(", ")}` : `${file(settingsFile)}`);
  const now = hashTree(projectsRoot);
  const changed = Object.keys(before.projects).filter((path) => now[path] !== before.projects[path]);
  checks.check(
    `${when}: every file of the projects is unchanged`,
    !changed.length && Object.keys(before.projects).length > 0,
    changed.length ? `changed or gone: ${changed.join(", ")}` : `${Object.keys(before.projects).length} files`,
  );
}

const file = (path) => path.split(/[\\/]/).slice(-2).join("/");

/** Whether the window uses the settings, rather than only having the file. */
export const settingsInUse = (page) =>
  page.evaluate(`({
    theme: document.documentElement.dataset.theme ?? "aurora",
    accent: document.documentElement.dataset.accent ?? "",
  })`);
