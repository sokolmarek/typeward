import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { BUILD_ARTIFACT_EXTENSIONS, SKIPPED_DIRS, compiledPdfs, isSyncIgnored } from "./ignore";

describe("isSyncIgnored", () => {
  // Both lists say what is not part of a project's sources. A name one of them
  // learns about and the other does not would be zipped but never synced, or
  // the reverse.
  it("matches the exclusions of the source zip export", () => {
    const rust = readFileSync(resolve("src-tauri/src/integrations/templates.rs"), "utf8");
    const strings = (source: string) => [...source.matchAll(/"([^"]+)"/g)].map((m) => m[1]);

    const dirs = /TEMPLATE_SKIP_DIRS[^=]*=\s*&?\[([^\]]*)\]/.exec(rust);
    expect(strings(dirs![1]).sort()).toEqual([...SKIPPED_DIRS].sort());

    const body = rust.slice(rust.indexOf("fn is_build_artifact"));
    const extensions = strings(body.slice(0, body.indexOf("\n}"))).filter((s) => !s.includes("."));
    expect(extensions.sort()).toEqual([...BUILD_ARTIFACT_EXTENSIONS].sort());
  });

  it.each([
    "main.aux",
    "chapters/one.LOG",
    "main.synctex.gz",
    "main.synctex(busy)",
    ".git/config",
    "sub/node_modules/x.js",
    ".typeward/project.json",
    "main.conflict-2026-05-22T18-30-00-000Z.tex",
    "fig/.DS_Store",
  ])("ignores %s", (rel) => expect(isSyncIgnored(rel)).toBe(true));

  it.each([".latexmkrc", ".gitignore", "main.tex", "fig/a.png", "fig/plot.pdf", "refs.bib", ".log"])(
    "uploads %s",
    (rel) => expect(isSyncIgnored(rel)).toBe(false),
  );
});

describe("compiledPdfs", () => {
  it("names the outputs of LaTeX and of Tectonic or Typst, but no figure", () => {
    const outputs = compiledPdfs(["src/thesis.tex", "chapters/one.tex", "logo.svg"], "src/thesis.tex");
    expect(outputs.has("thesis.pdf")).toBe(true);
    expect(outputs.has("src/thesis.pdf")).toBe(true);
    expect(outputs.has("one.pdf")).toBe(true);
    expect(outputs.has("figures/one.pdf")).toBe(false);
    expect(outputs.has("logo.pdf")).toBe(false);
  });
});
