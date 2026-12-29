// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// @ts-expect-error - plain .mjs build script, no type declarations by design.
import { TECTONIC_VERSION } from "./fetch-tectonic.lib.mjs";
// @ts-expect-error - plain .mjs build script, no type declarations by design.
import * as lib from "./licenses.lib.mjs";
import { read, ROOT } from "./visible-text";

const tmp = mkdtempSync(join(tmpdir(), "typeward-licenses-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function folder(name: string, files: string[]): string {
  const dir = join(tmp, name);
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "text");
  }
  return dir;
}

describe("the licenses of what ships", () => {
  it("finds license and notice files, also those of parts in other languages", () => {
    const dir = folder("libgit2-sys", [
      "LICENSE-MIT",
      "COPYRIGHT",
      "LICENCE.rst",
      "UNLICENSE",
      "libgit2/COPYING",
      "src/licenses.rs",
      "src/lib.rs",
      "README.md",
      "tests/fonts/LICENSE.txt",
      "node_modules/other/LICENSE",
    ]);
    expect(lib.licenseFiles("libgit2-sys", dir)).toEqual([
      "COPYRIGHT",
      "LICENCE.rst",
      "LICENSE-MIT",
      "UNLICENSE",
      "libgit2/COPYING",
    ]);
  });

  it("reads the crates from the tree, each version once", () => {
    const tree = [
      "typeward v0.1.1 (C:\\typeward\\src-tauri)",
      "serde v1.0.1",
      "serde_derive v1.0.1 (proc-macro)",
      "serde v1.0.1 (*)",
      "ndk-sys v0.6.0+11769913",
      "",
    ].join("\r\n");
    expect(lib.cratesOfTree(tree)).toEqual([
      "ndk-sys 0.6.0+11769913",
      "serde 1.0.1",
      "serde_derive 1.0.1",
      "typeward 0.1.1",
    ]);
  });

  it("takes the npm packages that reach the bundle", () => {
    const lock = {
      packages: {
        "": {},
        "node_modules/solid-js": {},
        "node_modules/a/node_modules/@corvu/utils": {},
        "node_modules/vite": { dev: true },
        "node_modules/tailwindcss": { dev: true },
        "node_modules/@napi-rs/canvas-linux-x64-gnu": { optional: true },
        "node_modules/@types/trusted-types": { optional: true },
      },
    };
    expect(lib.shippedNpmFolders(lock)).toEqual([
      "node_modules/solid-js",
      "node_modules/a/node_modules/@corvu/utils",
      "node_modules/tailwindcss",
    ]);
  });

  it("stops for a package without a license or without its text", () => {
    const kept = [{ crates: ["kept"], texts: [{ file: "LICENSE", text: "x" }] }, { crates: ["empty"], texts: [] }];
    const crate = (name: string, files: string[], license = "MIT") => ({
      name,
      version: "1.0.0",
      license,
      files,
    });
    expect(
      lib.problemsOf(
        [
          crate("fine", ["LICENSE"]),
          crate("kept", []),
          crate("empty", []),
          crate("only-a-part", ["icc/LICENSE"]),
          crate("only-a-notice", ["NOTICE"]),
          crate("unnamed", ["LICENSE"], ""),
        ],
        kept,
      ),
    ).toEqual([
      "empty 1.0.0 (MIT) comes without the text of its license",
      "only-a-part 1.0.0 (MIT) comes without the text of its license",
      "only-a-notice 1.0.0 (MIT) comes without the text of its license",
      "unnamed 1.0.0 names no license",
    ]);
  });

  it("wants the notices to name what comes with terms about its source", () => {
    const names = (packages: [string, string][]) =>
      lib.unexplained(
        packages.map(([name, license]) => ({ name, version: "1.0.0", license })),
        "| `named` | MPL-2.0 |",
      );
    expect(names([["named", "MPL-2.0"], ["choice", "MPL-2.0 OR Apache-2.0"], ["free", "MIT"]])).toEqual([]);
    expect(names([["other", "MPL-2.0"]])).toEqual([
      "other 1.0.0 is under MPL-2.0, and THIRD-PARTY-NOTICES.md does not name it",
    ]);
  });

  it("writes an equal text once, with everything it belongs to", () => {
    const groups = lib.groupTexts([
      { owner: "b 1", text: "MIT  License\r\n\r\nCopyright A" },
      { owner: "a 1", text: "MIT License\nCopyright A\n" },
      { owner: "c 1", text: "MIT License\nCopyright C\n" },
      { owner: "d 1", text: " \n" },
    ]);
    expect(groups.map((g: { owners: string[] }) => g.owners)).toEqual([["a 1", "b 1"], ["c 1"]]);
    const text: string = lib.render({
      version: "1.2.3",
      target: "x86_64-unknown-linux-gnu",
      crates: [{ name: "a", version: "1", license: "MIT", source: "https://example.org/a" }],
      npm: [{ name: "c", version: "1", license: "MIT", source: "" }],
      programs: [],
      groups,
    });
    expect(text).toContain("Typeward 1.2.3 (x86_64-unknown-linux-gnu)");
    expect(text).toContain("  a 1  MIT  https://example.org/a\n");
    expect(text).toContain("a 1, b 1\n");
    expect(text).not.toContain("Programs that come with the app");
    expect(text).not.toContain("\r");
  });

  it("keeps a text for every folder in scripts/licenses, and the right Tectonic", () => {
    const dir = join(ROOT, "scripts/licenses");
    const kept = lib.keptTexts(dir) as { program?: string; crates?: string[]; texts: unknown[] }[];
    const folders = readdirSync(dir).filter((f) => f !== "index.json");
    expect(kept.length).toBe(folders.length);
    expect(kept.filter((k) => k.texts.length === 0)).toEqual([]);
    const crates = kept.flatMap((k) => k.crates ?? []);
    expect(new Set(crates).size).toBe(crates.length);
    expect(kept.flatMap((k) => k.program ?? [])).toEqual([`Tectonic ${TECTONIC_VERSION}`]);
  });

  it("quotes the license of the Tectonic that ships", () => {
    const lines = (text: string) => text.trim().split(/\r?\n/);
    const notices = read("THIRD-PARTY-NOTICES.md");
    const section = notices.split(/^## License of Tectonic$/m)[1].split(/^## /m)[0];
    expect(lines(section).map((l) => l.replace(/^> ?/, ""))).toEqual(
      lines(read("scripts/licenses/tectonic/LICENSE")),
    );
    const versions = [...notices.matchAll(/tectonic[ @](\d+\.\d+\.\d+)/gi)].map((m) => m[1]);
    expect(new Set(versions)).toEqual(new Set([TECTONIC_VERSION]));
  });
});
