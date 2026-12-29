import { createEffect, createRoot } from "solid-js";
import { describe, it, expect, beforeEach } from "vitest";
import {
  activeFile,
  appendLiveLog,
  clearLiveLog,
  closeFile,
  downloadingPackages,
  openFile,
  openFiles,
  project,
  restoreFileContent,
  resetTabs,
  setActiveIndex,
  setProject,
  updateProject,
  type OpenFile,
} from "./editor-store";

function mk(over: Partial<OpenFile> = {}): OpenFile {
  return {
    path: "/proj/main.tex",
    relPath: "main.tex",
    content: "old",
    dirty: false,
    ...over,
  };
}

describe("editor-store restoreFileContent (crash recovery, TW-S1-02)", () => {
  beforeEach(() => resetTabs());

  it("bumps adoptGeneration when restoring different content into an open tab", () => {
    // The root file is typically already open when RecoveryDialog restores it.
    openFile(mk({ content: "on-disk", adoptGeneration: 0 }));
    restoreFileContent(mk({ content: "recovered" }));

    const f = openFiles()[0];
    expect(f.content).toBe("recovered");
    expect(f.dirty).toBe(true);
    // Bumped so the keyed editor remounts on the recovered content instead of
    // keeping the stale on-disk buffer captured at mount.
    expect(f.adoptGeneration).toBe(1);
  });

  it("does not bump adoptGeneration when the restored content is identical", () => {
    openFile(mk({ content: "same", adoptGeneration: 3 }));
    restoreFileContent(mk({ content: "same" }));
    expect(openFiles()[0].adoptGeneration).toBe(3);
  });

  it("opens a new tab (dirty) when the recovered file is not already open", () => {
    restoreFileContent(
      mk({ path: "/proj/other.tex", relPath: "other.tex", content: "x" }),
    );
    const f = openFiles().find((o) => o.relPath === "other.tex");
    expect(f?.dirty).toBe(true);
    expect(f?.content).toBe("x");
  });
});

describe("editor-store updateProject", () => {
  const at = (rootPath: string, name = "") => ({
    rootPath,
    name,
    rootFile: "main.tex",
    format: "latex" as const,
  });

  it("takes over new details of the open project", () => {
    setProject(at("/a", "Old name"));
    updateProject(at("/a", "New name"));
    expect(project()?.name).toBe("New name");
  });

  it("does not bring back a project that was left before the answer came", () => {
    setProject(at("/b"));
    updateProject(at("/a"));
    expect(project()?.rootPath).toBe("/b");
    setProject(null);
    updateProject(at("/a"));
    expect(project()).toBeNull();
  });
});

describe("editor-store closeFile", () => {
  it("goes to the tab on the left without showing the one on the right", () => {
    resetTabs();
    for (const name of ["a", "b", "c"]) openFile(mk({ path: `/${name}`, relPath: name }));
    setActiveIndex(1);
    const shown: (string | undefined)[] = [];
    createRoot((dispose) => {
      createEffect(() => shown.push(activeFile()?.relPath));
      queueMicrotask(dispose);
    });

    closeFile(1);

    expect(shown).toEqual(["b", "a"]);
  });
});

describe("a build that downloads packages", () => {
  beforeEach(() => clearLiveLog());

  it.each([
    ["Tectonic", "note: Running TeX ...\nnote: downloading amsmath.sty\n"],
    ["the built-in Typst compiler", "Downloading @preview/cetz:0.3.1\n"],
  ])("is noticed with %s, until the next build", (_, chunk) => {
    appendLiveLog(chunk);
    expect(downloadingPackages()).toBe(true);
    clearLiveLog();
    expect(downloadingPackages()).toBe(false);
  });

  it("is not one that only mentions a download", () => {
    appendLiveLog("Package hyperref: see the manual for downloading files\n");
    expect(downloadingPackages()).toBe(false);
  });
});
