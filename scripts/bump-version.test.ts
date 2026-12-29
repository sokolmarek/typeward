// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// @ts-expect-error - plain .mjs build script, no type declarations by design.
import * as lib from "./bump-version.lib.mjs";
import { read } from "./visible-text";

const FILES = (lib.CURRENT_RELEASE as { file: string }[]).map((e) => e.file);
const tmp = mkdtempSync(join(tmpdir(), "typeward-bump-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const bump = (file: string, text: string, version: string): string =>
  (lib.withVersion(file, text, version) as { text: string }).text;

describe("the version in the texts", () => {
  it.each(FILES)("moves on in %s, also twice, and nothing else changes", (file) => {
    const now = read(file);
    const [version] = lib.versionsIn(file, now) as string[];
    for (const next of ["7.8.9", "7.8.9-beta.1", "10.0.0"]) {
      const text = bump(file, now, next);
      expect(new Set(lib.versionsIn(file, text))).toEqual(new Set([next]));
      expect(bump(file, text, version)).toBe(now);
    }
  });

  it("keeps the names of the download files", () => {
    const readme = bump("README.md", read("README.md"), "7.8.9");
    const base = "https://github.com/sokolmarek/typeward/releases/download/v7.8.9/";
    const links = [...readme.matchAll(/\]\((https:\/\/[^)]*\/releases\/download\/[^)]*)\)/g)];
    expect(links.map((m) => m[1].replace(base, ""))).toEqual([
      "Typeward_7.8.9_x64-setup.exe",
      "Typeward_7.8.9_arm64-setup.exe",
      "Typeward_7.8.9_aarch64.dmg",
      "Typeward_7.8.9_x64.dmg",
      "Typeward_7.8.9_amd64.deb",
      "Typeward-7.8.9-1.x86_64.rpm",
      "Typeward_7.8.9_amd64.AppImage",
      "Typeward_7.8.9_arm64.deb",
      "Typeward-7.8.9-1.aarch64.rpm",
      "Typeward_7.8.9_aarch64.AppImage",
    ]);
    expect(readme).toContain("Still on 0.1.0?");
    expect(readme).toContain("before version 0.1.0");
  });

  it("stops when a place is gone", () => {
    const readme = read("README.md").replace(" is the current ", " is our ");
    expect(() => bump("README.md", readme, "7.8.9")).toThrow(/README\.md names .* 0 instead of 1/);
  });

  it("asks for notes that say something", () => {
    expect(lib.notesProblem(tmp, "7.8.9")).toMatch(/write \.github\/release-notes\/v7\.8\.9\.md/);
    mkdirSync(join(tmp, ".github/release-notes"), { recursive: true });
    const file = join(tmp, ".github/release-notes/v7.8.9.md");
    writeFileSync(file, " \n");
    expect(lib.notesProblem(tmp, "7.8.9")).not.toBeNull();
    writeFileSync(file, "What is new\n");
    expect(lib.notesProblem(tmp, "7.8.9")).toBeNull();
  });
});
