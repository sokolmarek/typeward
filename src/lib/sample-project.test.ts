import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeLibraryIpc } = await import("~/test/fake-library");
  return ipcMock(fakeLibraryIpc);
});
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("~/lib/watcher/client", () => ({
  watchProject: async (projectId: string) => ({ projectId, onEvent: () => () => {}, stop: async () => {} }),
}));
vi.mock("~/lib/lsp/client", () => ({
  wrap: (c: unknown) => c,
  startLsp: async () => Promise.reject(new Error("no language server")),
}));

import { closeProject } from "~/lib/open-project";
import { pendingToasts } from "~/lib/toast";
import { activeFile, compileState, lastResult, project } from "~/stores/editor-store";
import {
  buildSettings,
  hydrateSettings,
  setProjectsRoot,
} from "~/stores/settings-store";
import { fakeLibrary } from "~/test/fake-library";
import { openSample } from "./sample-project";

let route = "/projects";
const go = (to: string) => (route = to);

beforeEach(async () => {
  await closeProject({ ask: false });
  hydrateSettings(buildSettings());
  setProjectsRoot(fakeLibrary.root);
  fakeLibrary.reset();
  route = "/projects";
});

describe("the sample document", () => {
  it.each([
    ["typst", "/projects/Typst-sample", "main.typ"],
    ["latex", "/projects/LaTeX-sample", "main.tex"],
  ] as const)("is made, opened and compiled for %s", async (format, root, file) => {
    expect(await openSample(format, go)).toBe(true);

    expect(route).toBe(`/editor?path=${encodeURIComponent(root)}`);
    expect(project()?.rootPath).toBe(root);
    await vi.waitFor(() => expect(compileState()).toBe("ok"));
    expect(lastResult()?.outputPath).toBe(`${root}/main.pdf`);
    await vi.waitFor(() => expect(activeFile()?.relPath).toBe(file));
  });

  it("is the same one the next time", async () => {
    await openSample("typst", go);
    await closeProject({ ask: false });
    await openSample("typst", go);

    expect(fakeLibrary.projects).toHaveLength(1);
    await vi.waitFor(() => expect(fakeLibrary.compiled).toHaveLength(2));
  });

  it("is a new one when the last one is in the trash", async () => {
    fakeLibrary.projects = [
      {
        rootPath: fakeLibrary.folderOf("Typst sample"),
        name: "Typst sample",
        format: "typst",
        rootFile: "main.typ",
        trashedAt: 1,
      },
    ];
    expect(await openSample("typst", go)).toBe(true);
    expect(project()?.name).toBe("Typst sample 2");
    await closeProject({ ask: false });

    await openSample("typst", go);
    expect(project()?.name).toBe("Typst sample 2");
  });

  it("leaves the user where they are, with the reason, when it cannot be made", async () => {
    fakeLibrary.diskFull = true;
    expect(await openSample("latex", go)).toBe(false);

    expect(route).toBe("/projects");
    expect(project()).toBeNull();
    expect(pendingToasts().at(-1)).toMatchObject({
      title: "Couldn't open the sample",
      description: expect.stringContaining("not enough space"),
    });
  });
});
