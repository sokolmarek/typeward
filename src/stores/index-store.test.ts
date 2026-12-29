import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectIndexResult } from "~/ipc";

const h = vi.hoisted(() => ({
  indexProject: vi.fn(),
  unindexProject: vi.fn(),
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({ indexProject: h.indexProject, unindexProject: h.unindexProject });
});
vi.mock("~/lib/telemetry", () => ({ recordError: vi.fn() }));

import {
  clearProjectIndex,
  indexLabels,
  indexLoaded,
  loadProjectIndex,
} from "./index-store";

const labelled = (key: string): ProjectIndexResult => ({
  labels: [{ key, file: "main.tex", line: 1 } as ProjectIndexResult["labels"][number]],
  citations: [],
  truncated: false,
});

/** Scans that finish only when the test says so, one entry per started scan. */
let scans: { root: string; finish: () => void }[] = [];
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  for (const s of scans) s.finish();
  await settle();
  clearProjectIndex();
  scans = [];
  h.unindexProject.mockReset().mockResolvedValue(undefined);
  h.indexProject.mockReset().mockImplementation(
    (root: string) =>
      new Promise((resolve) => {
        scans.push({ root, finish: () => resolve(labelled(`from ${root}`)) });
      }),
  );
});

describe("index-store across a project switch", () => {
  it("indexes the new project when the old one was still being scanned", async () => {
    loadProjectIndex("/A");
    loadProjectIndex("/B");
    scans[0].finish();
    await settle();

    expect(scans.map((s) => s.root)).toEqual(["/A", "/B"]);
    expect(indexLoaded()).toBe(false);
    scans[1].finish();
    await settle();
    expect(indexLoaded()).toBe(true);
    expect(indexLabels().map((l) => l.key)).toEqual(["from /B"]);
  });

  it("does not rescan a project that was closed while its scan ran", async () => {
    loadProjectIndex("/A");
    loadProjectIndex("/A");
    clearProjectIndex();
    scans[0].finish();
    await settle();

    expect(scans.map((s) => s.root)).toEqual(["/A"]);
    expect(indexLabels()).toEqual([]);
    expect(indexLoaded()).toBe(false);
  });
});
