import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  running: [] as string[],
  /** Stops that finish only when the test says so. */
  finishStop: [] as (() => void)[],
  emit: (_: { paths: string[] }) => {},
}));

vi.mock("~/lib/watcher/client", () => ({
  watchProject: async (projectId: string, root: string) => {
    h.running.push(root);
    return {
      projectId,
      onEvent: (handler: (event: { paths: string[] }) => void) => {
        h.emit = handler;
        return () => {};
      },
      stop: () =>
        new Promise<void>((resolve) => {
          h.running.splice(h.running.indexOf(root), 1);
          h.finishStop.push(resolve);
        }),
    };
  },
}));
vi.mock("~/stores/index-store", () => ({ noteProjectFilesChanged: vi.fn() }));
vi.mock("~/stores/review-store", () => ({ noteReviewShardsChanged: vi.fn() }));
vi.mock("~/lib/toast", () => ({ notifyInfo: vi.fn() }));

import { startWatching, stopWatching } from "./watcher-store";

describe("watcher-store across a project switch", () => {
  it("does not lose the new watcher when the old one is slow to stop", async () => {
    await startWatching("/A");
    const stoppingA = stopWatching();
    await startWatching("/B");
    h.finishStop.shift()?.();
    await stoppingA;
    expect(h.running).toEqual(["/B"]);

    // The proof that /B is still held: it can be stopped.
    void stopWatching();
    expect(h.running).toEqual([]);
  });
});

describe("watcher-store events", () => {
  it("names the changed files, or nothing when some may have been missed", async () => {
    const root = "C:\\Users\\me\\Paper";
    const heard: (string[] | undefined)[] = [];
    await startWatching(root, undefined, (relPaths) => heard.push(relPaths));

    h.emit({ paths: [`${root}\\ch\\one.tex`, `${root}\\.typeward\\project.json`] });
    h.emit({ paths: [`${root}\\.typeward\\project.json`] });
    h.emit({ paths: [root] });

    expect(heard).toEqual([["ch/one.tex"], undefined]);
  });
});
