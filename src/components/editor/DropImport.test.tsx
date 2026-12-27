import { render, screen } from "@solidjs/testing-library";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  send: undefined as undefined | ((event: { payload: unknown }) => void),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (listener: typeof tauri.send) => {
      tauri.send = listener;
      return () => {};
    },
  }),
}));
vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalPathsChanged: () => {} }));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  return ipcMock({
    isDesktop: () => true,
    saveSettings: async () => undefined,
    importFilesIntoProject: async (root, dir, sources) =>
      sources.map((source) => {
        const rel = [dir, source.split("/").pop()].filter(Boolean).join("/");
        memoryFs.put(`${root}/${rel}`, "x");
        return rel;
      }),
  });
});

import { pendingToasts } from "~/lib/toast";
import { openFile, resetTabs, setProject } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { memoryFs } from "~/test/memory-fs";
import { DropImport } from "./DropImport";

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
const doc = "First line\nSecond line";
let view: EditorView;
let overText = true;

beforeEach(async () => {
  resetTabs();
  memoryFs.reset();
  memoryFs.put("/A/main.tex", doc);
  setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "Thesis" });
  openFile({ path: "/A/main.tex", relPath: "main.tex", content: doc, dirty: false });
  view = new EditorView({ state: EditorState.create({ doc }), parent: document.body });
  setActiveEditorView(view);
  view.posAtCoords = (() => 3) as typeof view.posAtCoords;
  document.elementFromPoint = () => (overText ? view.contentDOM : document.body);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  render(() => <DropImport />);
  await vi.waitFor(() => expect(tauri.send).toBeDefined());
});
afterEach(() => {
  setActiveEditorView(null);
  view.destroy();
  vi.unstubAllGlobals();
  tauri.send = undefined;
});

const drag = (type: string, ...paths: string[]) =>
  tauri.send!({ payload: { type, paths, position: { x: 5, y: 5 } } });

it("puts a picture dropped on the text into a figure below that line", async () => {
  overText = true;
  drag("enter", "/downloads/cat.png");
  screen.getByText("Drop to insert as a figure");
  drag("drop", "/downloads/cat.png");
  await vi.waitFor(() =>
    expect(view.state.doc.toString()).toMatch(
      /^First line\n\\begin\{figure\}[^]*\{figures\/cat\.png\}[^]*\\end\{figure\}\nSecond line$/,
    ),
  );
  expect(memoryFs.list("/A")).toEqual(["figures/cat.png", "main.tex"]);
  // The main file loads nothing that can show it.
  await vi.waitFor(() =>
    expect(pendingToasts().at(-1)).toMatchObject({
      title: "Saved figures/cat.png",
      actions: [{ label: "Add graphicx" }],
    }),
  );
});

it("adds anything else to the project, and pictures dropped beside the text", async () => {
  overText = true;
  drag("enter", "/downloads/data.csv");
  screen.getByText("Drop to add to Thesis");
  drag("drop", "/downloads/data.csv");
  await vi.waitFor(() => expect(memoryFs.has("/A/data.csv")).toBe(true));
  overText = false;
  drag("drop", "/downloads/dog.png");
  await vi.waitFor(() => expect(memoryFs.has("/A/dog.png")).toBe(true));
  expect(view.state.doc.toString()).toBe(doc);
});
