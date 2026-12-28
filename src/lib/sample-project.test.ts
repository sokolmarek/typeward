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
  setCompileEngine,
  setProjectsRoot,
} from "~/stores/settings-store";
import { computerWith } from "~/test/engine-probe";
import { fakeLibrary } from "~/test/fake-library";
import { openSample } from "./sample-project";

let route = "/projects";
const go = (to: string) => (route = to);

beforeEach(async () => {
  await closeProject({ ask: false });
  hydrateSettings(buildSettings());
  setProjectsRoot(fakeLibrary.root);
  setCompileEngine("system-tex");
  fakeLibrary.reset();
  route = "/projects";
});

describe("the sample document", () => {
  it.each([
    ["typst", "/projects/Typst-sample", "main.typ"],
    ["latex", "/projects/LaTeX-sample", "main.tex"],
  ] as const)("is made, opened and compiled for %s", async (format, root, file) => {
    const tex = computerWith({ pdflatex: "4.27", latexmk: "4.86" });
    expect(await openSample(format, tex, go)).toBe(true);

    expect(route).toBe(`/editor?path=${encodeURIComponent(root)}`);
    expect(project()?.rootPath).toBe(root);
    await vi.waitFor(() => expect(compileState()).toBe("ok"));
    expect(lastResult()?.outputPath).toBe(`${root}/main.pdf`);
    await vi.waitFor(() => expect(activeFile()?.relPath).toBe(file));
  });

  it.each([
    // MiKTeX without Perl, which its latexmk needs, and a TeX without latexmk.
    ["does not run", { pdflatex: "4.27", latexmk: null }, "engine-bibtex"],
    ["is not there", { pdflatex: "4.27" }, "engine-bibtex"],
    ["runs", { pdflatex: "4.27", latexmk: "4.86" }, "latexmk"],
  ])("gets its citation and references also where latexmk %s", async (_, tools, recipe) => {
    expect(await openSample("latex", computerWith(tools), go)).toBe(true);
    await vi.waitFor(() => expect(compileState()).toBe("ok"));
    expect(fakeLibrary.recipe).toBe(recipe);
  });

  it("is the same one the next time", async () => {
    await openSample("typst", null, go);
    await closeProject({ ask: false });
    await openSample("typst", null, go);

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
    expect(await openSample("typst", null, go)).toBe(true);
    expect(project()?.name).toBe("Typst sample 2");
    await closeProject({ ask: false });

    await openSample("typst", null, go);
    expect(project()?.name).toBe("Typst sample 2");
  });

  it("leaves the user where they are, with the reason, when it cannot be made", async () => {
    fakeLibrary.diskFull = true;
    expect(await openSample("latex", null, go)).toBe(false);

    expect(route).toBe("/projects");
    expect(project()).toBeNull();
    expect(pendingToasts().at(-1)).toMatchObject({
      title: "Couldn't open the sample",
      description: expect.stringContaining("not enough space"),
    });
  });
});
