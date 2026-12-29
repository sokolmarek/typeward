import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { For, Show } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

// The real screen, session, editor store and CodeMirror, behind a real router.
// Only the shell around the editor and the native side are replaced.
const h = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  heldReads: new Map<string, Promise<void>>(),
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    loadSettings: vi.fn(async () => Promise.reject(new Error("no IPC"))),
    saveSettings: vi.fn(async () => undefined),
    openProject: vi.fn(async (root: string) => {
      if (!h.disk.has(`${root}/main.tex`)) throw new Error("project folder is missing");
      return { rootPath: root, rootFile: "main.tex", format: "latex", name: root.slice(1) } as Project;
    }),
    readProjectTextFile: vi.fn(async (root: string, rel: string) => {
      await h.heldReads.get(`${root}/${rel}`);
      return h.disk.get(`${root}/${rel}`) ?? Promise.reject("os error 2");
    }),
    writeProjectTextFile: vi.fn(async () => undefined),
    clearSnapshot: vi.fn(async () => undefined),
    listOrphanSnapshots: vi.fn(async () => []),
    touchProjectOpened: vi.fn(async () => undefined as never),
    probeLastBuildOutput: vi.fn(async () => null),
    historyRecord: vi.fn(async () => true),
  });
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("~/integrations/cloud/init", () => ({
  hasSyncConflict: () => false,
  notifyLocalSave: vi.fn(),
}));
vi.mock("~/stores/lsp-store", () => ({ startSession: vi.fn(), stopAllSessions: vi.fn() }));
vi.mock("~/stores/watcher-store", () => ({ startWatching: vi.fn(), stopWatching: vi.fn() }));
vi.mock("~/stores/index-store", () => ({
  loadProjectIndex: vi.fn(),
  clearProjectIndex: vi.fn(),
  indexLoaded: () => false,
}));
vi.mock("~/stores/review-store", () => ({
  loadThreads: vi.fn(),
  resetThreads: vi.fn(),
  flushPendingReviewSave: vi.fn(async () => {}),
  addThread: vi.fn(),
  requestReviewPanelIntent: vi.fn(),
}));
for (const part of ["HistoryMenu", "LayoutMenu", "ProjectSwitcherMenu", "DropImport"]) {
  vi.doMock(`~/components/editor/${part}`, () => ({ [part]: () => null }));
}
vi.mock("~/components/sync/SyncStatusBadge", () => ({ SyncStatusBadge: () => null }));
vi.mock("./shells/text-shell", async () => {
  const { CodeMirror } = await import("~/components/editor/CodeMirror");
  const store = await import("~/stores/editor-store");
  const { editorLayout } = await import("~/stores/ui-store");
  const { activePane, paneTier } = await import("~/stores/viewport-store");
  const editorOnScreen = () =>
    paneTier() === "one" ? activePane() === "editor" : editorLayout() !== "preview";
  return {
    TextShell: () => (
      <div data-editor-shell data-testid="shell">
        <For each={store.openFiles().map((f) => f.relPath)}>{(rel) => <i>{rel}</i>}</For>
        <Show when={editorOnScreen() && store.activeFile()?.path} keyed>
          {(path) => (
            <CodeMirror
              value={store.openFiles().find((f) => f.path === path)!.content}
              stashKey={path}
              onChange={(text) => store.updateFileContentByPath(path, text)}
            />
          )}
        </Show>
      </div>
    ),
  };
});

import { UnsavedChangesDialog } from "~/components/editor/UnsavedChangesDialog";
import { getCommand } from "~/commands/registry";
import { setNavigator } from "~/commands/palette-store";
import { closeProject, openProjectFile, tabsReady } from "~/lib/open-project";
import { pendingToasts } from "~/lib/toast";
import {
  activeFile,
  openFiles,
  project,
  requestGotoSource,
  requestOpenFile,
  updateFileContentByPath,
} from "~/stores/editor-store";
import {
  currentCursorLine,
  getActiveEditorView,
  setCursorLine,
} from "~/stores/editor-view-store";
import { setEditorSettings } from "~/stores/settings-store";
import { editorLayout, setEditorLayout } from "~/stores/ui-store";
import {
  __setViewportWidthForTest,
  activePane,
  filesDrawerOpen,
  setActivePane,
  setFilesDrawerOpen,
} from "~/stores/viewport-store";

const { default: EditorScreen } = await import("./EditorScreen");

// CodeMirror measures its text on the next frame. jsdom has no layout, so the
// method it asks is missing and the frame would throw after the test had passed.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const LONG = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
const route = (root: string) => `/editor?path=${encodeURIComponent(root)}`;
const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 5 });

let history: ReturnType<typeof createMemoryHistory>;
const go = (to: string) => history.set({ value: to });
const showsEditorOf = (root: string) =>
  until(() => {
    expect(project()?.rootPath).toBe(root);
    expect(tabsReady()).toBe(true);
    expect(screen.getByTestId("shell")).toBeTruthy();
  });

beforeEach(async () => {
  setEditorSettings((s) => ({ ...s, autosaveEnabled: false }));
  await closeProject({ ask: false });
  localStorage.clear();
  h.disk.clear();
  h.heldReads.clear();
  h.disk.set("/A/main.tex", LONG);
  h.disk.set("/A/ch.tex", LONG.replace(/\n/g, "\r\n"));
  h.disk.set("/B/main.tex", LONG);
  h.disk.set("/B/chapters/intro.tex", LONG);
  history = createMemoryHistory();
  go("/projects");
  setNavigator(go);
  render(() => (
    <>
      <MemoryRouter history={history}>
        <Route path="/projects" component={() => <p>Library</p>} />
        <Route path="/settings" component={() => <p>Settings screen</p>} />
        <Route path="/editor" component={EditorScreen} />
      </MemoryRouter>
      <UnsavedChangesDialog />
    </>
  ));
});
afterEach(cleanup);

describe("EditorScreen", () => {
  // The styles leave out the blur behind these panels where it is costly.
  it("has only the ambient light behind its panels", async () => {
    go(route("/A"));
    await showsEditorOf("/A");
    expect(document.querySelector(".still-backdrop > .ambient")).toBeTruthy();
    expect(document.querySelector(".still-backdrop .glass")).toBeTruthy();
  });

  it("is as the user left it after a visit to Settings", async () => {
    go(route("/A"));
    await showsEditorOf("/A");
    // Never edited, with Windows line ends: the cursor must survive here too.
    await openProjectFile("ch.tex");
    setCursorLine(23);

    go("/settings");
    await until(() => expect(screen.queryByTestId("shell")).toBeNull());
    expect(getCommand("editor.closeTab")).toBeUndefined();

    go(route("/A"));
    await showsEditorOf("/A");
    expect(openFiles().map((f) => f.relPath)).toEqual(["main.tex", "ch.tex"]);
    expect(activeFile()?.relPath).toBe("ch.tex");
    expect(currentCursorLine()).toBe(23);
    expect(getCommand("editor.closeTab")).toBeDefined();
  });

  it("is ready to type in when it opens, unless something else has the keyboard", async () => {
    const inEditor = () => !!document.activeElement?.closest(".cm-content");
    go(route("/A"));
    await until(() => expect(inEditor()).toBe(true));
    go("/settings");
    await until(() => expect(inEditor()).toBe(false));
    go(route("/A"));
    await until(() => expect(inEditor()).toBe(true));

    const palette = document.createElement("input");
    document.body.append(palette);
    palette.focus();
    go(route("/B"));
    await showsEditorOf("/B");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(palette);
    palette.remove();
  });

  it("keeps the keyboard in the editor when a jump opens another file", async () => {
    go(route("/A"));
    await showsEditorOf("/A");
    const focusedFile = () =>
      document.activeElement?.closest(".cm-content") ? activeFile()?.relPath : null;
    getActiveEditorView()!.focus();
    expect(focusedFile()).toBe("main.tex");
    requestGotoSource("ch.tex", 5);
    await until(() => expect(currentCursorLine()).toBe(5));
    await until(() => expect(focusedFile()).toBe("ch.tex"));
  });

  describe("a jump while the source is hidden", () => {
    afterEach(() => {
      setEditorLayout("split");
      setActivePane("editor");
      __setViewportWidthForTest(1024);
    });

    it("brings it back from behind the PDF, at the line and ready to type in", async () => {
      go(route("/A"));
      await showsEditorOf("/A");
      setEditorLayout("preview");
      expect(getActiveEditorView()).toBeNull();
      requestGotoSource("main.tex", 12);
      await until(() => expect(currentCursorLine()).toBe(12));
      expect(editorLayout()).toBe("split");
      expect(document.activeElement?.closest(".cm-content")).toBeTruthy();
    });

    it("turns to the editor where one pane shows at a time", async () => {
      go(route("/A"));
      await showsEditorOf("/A");
      __setViewportWidthForTest(700);
      setActivePane("preview");
      requestGotoSource("ch.tex", 7, { from: 14, to: 20 });
      await until(() => expect(activeFile()?.relPath).toBe("ch.tex"));
      await until(() =>
        expect(getActiveEditorView()?.state.selection.main).toMatchObject({ from: 14, to: 20 }),
      );
      expect(activePane()).toBe("editor");
    });

    it("takes away the file drawer that covers it", async () => {
      go(route("/A"));
      await showsEditorOf("/A");
      __setViewportWidthForTest(900);
      setFilesDrawerOpen(true);
      requestGotoSource("main.tex", 9);
      await until(() => expect(filesDrawerOpen()).toBe(false));
      await until(() => expect(currentCursorLine()).toBe(9));
      expect(document.activeElement?.closest(".cm-content")).toBeTruthy();
    });
  });

  it("lets the user back to unsaved text when the project file cannot be read", async () => {
    go(route("/A"));
    await showsEditorOf("/A");
    updateFileContentByPath("/A/main.tex", "typed");
    go("/settings");
    await until(() => expect(screen.queryByTestId("shell")).toBeNull());

    h.disk.delete("/A/main.tex");
    go(route("/A"));
    await until(() => expect(pendingToasts().at(-1)?.title).toBe("Couldn't open project"));
    expect(history.get()).toBe(route("/A"));
    expect(screen.getByTestId("shell")).toBeTruthy();
    expect(activeFile()).toMatchObject({ content: "typed", dirty: true });
  });

  it("reopens a project with the cursor where it was", async () => {
    go(route("/A"));
    await showsEditorOf("/A");
    setCursorLine(17);
    go(route("/B"));
    await showsEditorOf("/B");
    expect(currentCursorLine()).toBe(1);
    go(route("/A"));
    await showsEditorOf("/A");
    expect(currentCursorLine()).toBe(17);
  });

  it("ends on the file that was opened from outside, whichever read is slower", async () => {
    let release!: () => void;
    h.heldReads.set("/B/main.tex", new Promise<void>((r) => (release = r)));
    requestOpenFile("/B", "chapters/intro.tex");
    go(route("/B"));
    await until(() => expect(project()?.rootPath).toBe("/B"));
    release();
    await until(() => expect(activeFile()?.relPath).toBe("chapters/intro.tex"));
    expect(openFiles().map((f) => f.relPath)).toEqual(["main.tex", "chapters/intro.tex"]);
  });

  it("jumps to a line once, not again on the next visit", async () => {
    go(route("/A"));
    await showsEditorOf("/A");
    requestGotoSource("ch.tex", 30);
    await until(() => expect(currentCursorLine()).toBe(30));
    setCursorLine(5);
    go("/settings");
    await until(() => expect(screen.queryByTestId("shell")).toBeNull());
    go(route("/A"));
    await showsEditorOf("/A");
    expect(currentCursorLine()).toBe(5);
  });

  it("asks about unsaved text, and stays in the project on Cancel", async () => {
    go(route("/A"));
    await showsEditorOf("/A");
    updateFileContentByPath("/A/main.tex", "typed");

    go(route("/B"));
    await until(() => expect(screen.getByRole("dialog").textContent).toContain("main.tex"));
    fireEvent.click(screen.getByText("Cancel"));
    await until(() => expect(history.get()).toBe(route("/A")));
    expect(activeFile()).toMatchObject({ path: "/A/main.tex", content: "typed", dirty: true });

    go(route("/B"));
    fireEvent.click(await screen.findByText("Don't save"));
    await showsEditorOf("/B");
    expect(openFiles().map((f) => f.path)).toEqual(["/B/main.tex"]);
    expect(history.get()).toBe(route("/B"));
  });

  it("returns to the open project when another one cannot be opened", async () => {
    go(route("/A"));
    await showsEditorOf("/A");
    go(route("/Gone"));
    await until(() => expect(history.get()).toBe(route("/A")));
    expect(screen.getByTestId("shell")).toBeTruthy();
    expect(project()?.rootPath).toBe("/A");
  });

  it("returns to the library when the user came from there", async () => {
    go(route("/A"));
    await showsEditorOf("/A");
    go("/projects");
    await until(() => expect(screen.queryByText("Library")).toBeTruthy());
    go(route("/Gone"));
    await until(() => expect(history.get()).toBe("/projects"));
    expect(project()?.rootPath).toBe("/A");
  });
});
