import { fireEvent, render } from "@solidjs/testing-library";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

// A file operation in the Files tab has to reach the server: the assertions
// look at what the server holds after the real sync engine ran. The Rust file
// commands are stood in for by the same operation on the in-memory disk.
const tauri = vi.hoisted(() => ({
  picked: [] as string[],
  drop: undefined as undefined | ((event: { payload: unknown }) => void),
}));

vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: async () => true,
  open: async () => tauri.picked,
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (listener: typeof tauri.drop) => {
      tauri.drop = listener;
      return () => {};
    },
  }),
}));
vi.mock("~/integrations/cloud/webdav/ipc", async () => (await import("~/test/memory-dav")).davIpcMock);
// Its store does not resolve under the test runner, and no test looks at toasts.
vi.mock("~/components/feedback/Toaster", () => ({
  notifyError: () => {},
  notifySuccess: () => {},
}));
vi.mock("~/commands/actions", () => ({
  saveAllDirtyFiles: async () => {},
  deletePathAndCloseTabs: async (p: Project, relPath: string) => {
    const ipc = await import("~/ipc");
    await ipc.deleteProjectPath(p.rootPath, relPath);
  },
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  const move = async (root: string, from: string, to: string) => {
    await memoryFs.mkdir(`${root}/${to}`.replace(/\/[^/]*$/, ""), { recursive: true });
    await memoryFs.rename(`${root}/${from}`, `${root}/${to}`);
  };
  return ipcMock({
    saveSettings: async () => {},
    gitAvailable: () => false,
    isDesktop: () => true,
    writeProjectTextFile: async (root: string, rel: string, content: string) =>
      memoryFs.put(`${root}/${rel}`, content),
    readProjectTextFile: async (root: string, rel: string) => memoryFs.text(`${root}/${rel}`)!,
    renameProjectFile: move,
    moveProjectPath: async (root: string, rel: string, destination: string) => {
      const target = [destination, rel.split("/").pop()].filter(Boolean).join("/");
      await move(root, rel, target);
      return target;
    },
    duplicateProjectFile: async (root: string, rel: string) => {
      const copy = rel.replace(/(\.\w+)$/, " copy$1");
      memoryFs.put(`${root}/${copy}`, Uint8Array.from(memoryFs.bytes(`${root}/${rel}`)!));
      return copy;
    },
    deleteProjectPath: (root: string, rel: string) =>
      memoryFs.remove(`${root}/${rel}`, { recursive: true }),
    importFilesIntoProject: async (root: string, dir: string, sources: string[]) =>
      sources.map((source) => {
        const rel = [dir, source.split("/").pop()].filter(Boolean).join("/");
        memoryFs.put(`${root}/${rel}`, Uint8Array.from([137, 80, 255, 0]));
        return rel;
      }),
    renameProjectLabel: async (root: string, oldKey: string, newKey: string) => {
      const text = memoryFs.text(`${root}/main.tex`)!;
      memoryFs.put(`${root}/main.tex`, text.split(oldKey).join(newKey));
      return { filesChanged: ["main.tex"], occurrences: 1 } as never;
    },
  });
});

import { DropImport } from "~/components/editor/DropImport";
import { EditorSidebar } from "~/components/editor/EditorSidebar";
import { initCloudSync, setCloudPullListener } from "~/integrations/cloud/init";
import { renameLabelWorkflow } from "~/lib/rename-label";
import { resetTabs, setProject } from "~/stores/editor-store";
import {
  integrationsSettings,
  setIntegrationsSettings,
  setProjectsRoot,
} from "~/stores/settings-store";
import { memoryDav } from "~/test/memory-dav";
import {
  PROJECT_ROOT,
  boundAccount,
  boundProject,
  local,
  remote,
  resetSync,
  teardownSync,
  until,
} from "~/test/sync-harness";

beforeAll(() => {
  // jsdom has none, and the sidebar measures its tab strip with one.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  setProjectsRoot("/projects");
  setIntegrationsSettings({ ...integrationsSettings(), cloud: { accounts: [boundAccount] } });
  initCloudSync();
});

beforeEach(async () => {
  resetSync();
  resetTabs();
  remote.put("main.tex", "\\label{old}");
  remote.put("fig/a.png", Uint8Array.from([137, 80, 78, 71, 255]));
  setProject(boundProject);
  await until(() => local.list().length === 2, "the project was pulled");
  memoryDav.log = [];
});

afterEach(async () => {
  setProject(null);
  setCloudPullListener(null);
  // Long enough for the engine to drain and stop.
  await until(() => true, "");
  await teardownSync();
});

const serverHas = (...files: string[]) =>
  until(() => String(remote.list()) === String(files.sort()), `the server has ${files.join(", ")}`);

/** The new name must be on the server before the old one is taken away. */
function expectNoGapBetween(uploaded: string, deleted: string) {
  const order = memoryDav.log.filter((r) => /^(PUT|DELETE) /.test(r)).map((r) => r.split("/").pop());
  expect(order).toEqual([uploaded, deleted].map((p) => p.split("/").pop()));
}

function sidebar() {
  render(() => (
    <EditorSidebar
      tab="files"
      setTab={() => {}}
      outlineCollapsed
      setOutlineCollapsed={() => {}}
      onSelectFile={async () => false}
    />
  ));
  const label = (el: HTMLElement) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("[aria-hidden]").forEach((hint) => hint.remove());
    return copy.textContent?.trim();
  };
  const byText = (selector: string, text: string) =>
    [...document.querySelectorAll<HTMLElement>(selector)].find((el) => label(el) === text);
  const click = async (selector: string, text: string) => {
    await until(() => byText(selector, text) !== undefined, `"${text}" is shown`);
    byText(selector, text)!.click();
  };
  return {
    click,
    async menu(node: string, item: string) {
      await until(() => byText('[role="treeitem"]', node) !== undefined, `${node} is listed`);
      fireEvent.contextMenu(byText('[role="treeitem"]', node)!);
      await click('[role="menuitem"]', item);
    },
    async answer(name: string, confirm: string) {
      await until(() => document.querySelector('[role="dialog"] input') !== null, "it asks");
      const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
      fireEvent.input(input, { target: { value: name } });
      await click("button", confirm);
    },
  };
}

describe("file operations of a synced project", () => {
  it("creates a new file on the server", async () => {
    const ui = sidebar();
    document.querySelector<HTMLElement>('button[aria-label="New file"]')!.click();
    await ui.answer("chapters/one.tex", "Create");
    await serverHas("chapters/one.tex", "fig/a.png", "main.tex");
  });

  it("renames a file on the server", async () => {
    const ui = sidebar();
    await ui.click('[role="treeitem"]', "fig");
    await ui.menu("a.png", "Rename…");
    await ui.answer("b.png", "Rename");
    await serverHas("fig/b.png", "main.tex");
    expect(remote.bytes("fig/b.png")).toEqual([137, 80, 78, 71, 255]);
    expectNoGapBetween("fig/b.png", "fig/a.png");
  });

  it("renames a folder on the server", async () => {
    const ui = sidebar();
    await ui.menu("fig", "Rename…");
    await ui.answer("figures", "Rename");
    await serverHas("figures/a.png", "main.tex");
    expectNoGapBetween("figures/a.png", "fig/a.png");
  });

  it("moves a file on the server", async () => {
    const ui = sidebar();
    await ui.menu("main.tex", "Move to…");
    await ui.click('[role="dialog"] button', "fig");
    await serverHas("fig/a.png", "fig/main.tex");
    expectNoGapBetween("fig/main.tex", "main.tex");
  });

  it("uploads a duplicate", async () => {
    const ui = sidebar();
    await ui.menu("main.tex", "Duplicate");
    await serverHas("fig/a.png", "main copy.tex", "main.tex");
  });

  it("deletes a folder's files on the server", async () => {
    const ui = sidebar();
    await ui.menu("fig", "Delete…");
    await serverHas("main.tex");
  });

  it("uploads files picked with Add files", async () => {
    tauri.picked = ["/downloads/plot.png"];
    const ui = sidebar();
    await ui.menu("fig", "Add files here…");
    await serverHas("fig/a.png", "fig/plot.png", "main.tex");
  });

  it("uploads files dropped on the window", async () => {
    const scope = globalThis as { __TAURI_INTERNALS__?: unknown };
    scope.__TAURI_INTERNALS__ = {};
    render(() => <DropImport />);
    await until(() => tauri.drop !== undefined, "the drop target is ready");
    delete scope.__TAURI_INTERNALS__;

    tauri.drop!({ payload: { type: "drop", paths: ["/downloads/plot.png"] } });

    await serverHas("fig/a.png", "main.tex", "plot.png");
    expect(remote.bytes("plot.png")).toEqual([137, 80, 255, 0]);
  });

  it("uploads the files a label rename rewrote", async () => {
    await renameLabelWorkflow(PROJECT_ROOT, "old", "new");
    await until(() => remote.text("main.tex") === "\\label{new}", "the rewrite is uploaded");
  });
});

describe("sync lifecycle", () => {
  it("keeps the engine, and what it has queued, when project data changes", async () => {
    local.put("main.tex", "edited");
    const { notifyLocalSave } = await import("~/integrations/cloud/init");
    notifyLocalSave(PROJECT_ROOT, ["main.tex"]);
    memoryDav.log = [];

    // For example the deadline or a tag, saved before the upload was sent.
    setProject({ ...boundProject, tags: ["thesis"] });

    await until(() => remote.text("main.tex") === "edited", "the edit is uploaded");
    // A restarted engine would have listed the server again first.
    expect(memoryDav.log[0]).toMatch(/^PUT /);
  });

  it("tells the registered listener which files a pull changed", async () => {
    const heard: unknown[] = [];
    setCloudPullListener((rootPath, relPath) => {
      heard.push([rootPath, relPath]);
      throw new Error("a listener that fails must not stop sync");
    });
    remote.put("main.tex", "their edit");

    await until(() => local.text("main.tex") === "their edit", "the edit was pulled");
    await until(() => heard.length > 0, "the listener was called");

    expect(heard).toEqual([[PROJECT_ROOT, "main.tex"]]);
  });
});
