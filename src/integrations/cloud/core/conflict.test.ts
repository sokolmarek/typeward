import { describe, expect, it } from "vitest";

import type { SyncConflict } from "~/integrations/types";

import { decideConflict, fileToKeep, parseConflictCopy, suffixWithConflict } from "./conflict";

describe("suffixWithConflict", () => {
  const at = Date.UTC(2026, 4, 22, 18, 30, 0);

  it("inserts the suffix before the extension", () => {
    expect(suffixWithConflict("main.tex", at)).toBe(
      "main.conflict-2026-05-22T18-30-00-000Z.tex",
    );
  });

  it("handles nested paths", () => {
    expect(suffixWithConflict("fig/diagram.png", at)).toBe(
      "fig/diagram.conflict-2026-05-22T18-30-00-000Z.png",
    );
  });

  it("appends when there's no extension", () => {
    expect(suffixWithConflict("Makefile", at)).toBe(
      "Makefile.conflict-2026-05-22T18-30-00-000Z",
    );
  });

  it("ignores dotfiles' leading dot for extension detection", () => {
    expect(suffixWithConflict(".env", at)).toBe(
      ".env.conflict-2026-05-22T18-30-00-000Z",
    );
  });
});

describe("decideConflict", () => {
  it("prefers the newer side", () => {
    expect(decideConflict(200, 100)).toBe("local");
    expect(decideConflict(100, 200)).toBe("remote");
  });

  it("gives ties to local (deterministic, and the user's recent work wins)", () => {
    expect(decideConflict(100, 100)).toBe("local");
  });
});

describe("parseConflictCopy", () => {
  it("finds the original of every name suffixWithConflict makes", () => {
    for (const rel of ["main.tex", "fig/diagram.png", "Makefile", ".env", "a.b/c.d.tex"]) {
      expect(parseConflictCopy(suffixWithConflict(rel, Date.now()))).toBe(rel);
    }
  });

  it("leaves names alone that only look similar", () => {
    for (const rel of ["main.tex", "notes.conflict-resolution.tex", "a.conflict-2026.tex"]) {
      expect(parseConflictCopy(rel)).toBeNull();
    }
  });
});

describe("fileToKeep", () => {
  const conflict = (sidecarHolds: SyncConflict["sidecarHolds"]): SyncConflict => ({
    relPath: "main.tex",
    sidecarRelPath: "main.conflict-2026-05-22T18-30-00-000Z.tex",
    sidecarHolds,
    originalMissing: false,
  });

  it("follows whose version the copy holds", () => {
    expect(fileToKeep(conflict("local"), "mine")).toBe("copy");
    expect(fileToKeep(conflict("local"), "theirs")).toBe("original");
    expect(fileToKeep(conflict("remote"), "mine")).toBe("original");
    expect(fileToKeep(conflict("remote"), "theirs")).toBe("copy");
  });
});
