import { render, screen, waitFor } from "@solidjs/testing-library";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock({ ...fakeDisk.ipc, saveSettings: async () => undefined });
});

import { fakeDisk } from "~/test/fake-disk";
import { openFile, resetTabs, setProject, updateFileContentByPath } from "~/stores/editor-store";
import { pushCursor, setActiveEditorView } from "~/stores/editor-view-store";
import { WordCounts } from "./WordCounts";

const chapter = "\\section{First}\nThree more words.";

beforeEach(() => {
  resetTabs();
  setActiveEditorView(null);
  setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" });
  fakeDisk.reset({
    "main.tex": "\\begin{document}\\input{one}\\input{two}\\end{document}",
    "one.tex": chapter,
    "two.tex": "And two.",
  });
  openFile({ path: "/A/one.tex", relPath: "one.tex", content: chapter, dirty: false });
});

const value = (label: string) => screen.getByText(label).nextElementSibling!.textContent;

it("shows the words of the open file and of the whole project, saved or not", async () => {
  render(() => <WordCounts />);
  await waitFor(() => expect(value("Words in file")).toBe("4"));
  await waitFor(() => expect(value("In project")).toBe("6"));

  updateFileContentByPath("/A/one.tex", `${chapter} And more.`);
  await waitFor(() => expect(value("Words in file")).toBe("6"));
  await waitFor(() => expect(value("In project")).toBe("8"));
});

it("shows the words of the selection while there is one", async () => {
  const view = new EditorView({
    state: EditorState.create({
      doc: chapter,
      extensions: EditorState.allowMultipleSelections.of(true),
    }),
  });
  setActiveEditorView(view);
  render(() => <WordCounts />);
  await waitFor(() => expect(value("Words in file")).toBe("4"));

  const from = chapter.indexOf("Three");
  view.dispatch({
    selection: EditorSelection.create([
      EditorSelection.range(0, from),
      EditorSelection.range(from, chapter.indexOf("words")),
    ]),
  });
  pushCursor(view.state);
  await waitFor(() => expect(value("Words selected")).toBe("3"));

  view.dispatch({ selection: { anchor: 0 } });
  pushCursor(view.state);
  await waitFor(() => expect(value("Words in file")).toBe("4"));
});
