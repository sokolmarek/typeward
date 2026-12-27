import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";

const clipboard = vi.hoisted(() => ({ text: "" }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: async () => clipboard.text,
  writeText: async (text: string) => {
    clipboard.text = text;
  },
}));
vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({ saveSettings: async () => undefined }));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalPathsChanged: () => {} }));

import { registerBaseEditorMenuActions } from "./base-actions";
import { buildEditorMenuContext, editorMenuGroups } from "./registry";

// jsdom has no layout, and scrolling to the cursor asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

it("cuts, copies and pastes at every cursor", async () => {
  registerBaseEditorMenuActions();
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: "one two three",
      selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(8, 13)]),
      extensions: EditorState.allowMultipleSelections.of(true),
    }),
  });
  const run = async (label: string): Promise<void> => {
    const context = buildEditorMenuContext(view, "/p/a.tex", "a.tex");
    await editorMenuGroups(context)
      .flat()
      .find((action) => action.label === label)!
      .run(context);
  };

  await run("Copy");
  expect(clipboard.text).toBe("one\nthree");
  clipboard.text = "";
  await run("Cut");
  expect(clipboard.text).toBe("one\nthree");
  expect(view.state.doc.toString()).toBe(" two ");
  clipboard.text = "x\r\ny";
  await run("Paste");
  expect(view.state.doc.toString()).toBe("x\ny two x\ny");
  expect(view.state.selection.ranges.map((r) => r.head)).toEqual([3, 11]);
  view.destroy();
});
