import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { goToDefinition } from "~/lib/editing/definition";
import { formatDocument } from "~/lib/editing/format-document";
import { pendingToasts } from "~/lib/toast";
import { clearGotoSource, gotoSourceIntent, setProject } from "~/stores/editor-store";
import type { JsonRpcClient } from "./client";
import { initSession } from "./cm6";

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({ saveSettings: async () => undefined }));

// jsdom has no layout, and measuring the text asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const ROOT = "file:///C:/thesis";
const at = (line: number, from: number, to = from) => ({
  start: { line, character: from },
  end: { line, character: to },
});

/** An editor whose server gives `answers`, by method. */
const attached = async (doc: string, answers: Record<string, unknown>) => {
  const client: JsonRpcClient = {
    request: async (method: string) =>
      (method === "initialize"
        ? {
            capabilities: {
              definitionProvider: true,
              documentFormattingProvider: true,
            },
          }
        : answers[method]) as never,
    notify: () => {},
    onNotification: () => () => {},
    stop: async () => {},
  };
  const session = await initSession(client, ROOT);
  return new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        session.document({ uri: `${ROOT}/main.typ`, languageId: "typst" }),
      ],
    }),
  });
};
const newToasts = (seen: number) => pendingToasts().slice(seen).map((t) => t.title);

describe("go to definition", () => {
  beforeEach(() => {
    setProject({ rootPath: "C:\\thesis", rootFile: "main.typ", format: "typst", name: "t" });
    clearGotoSource();
  });

  it("opens another file of the project, from either kind of answer", async () => {
    const target = `${ROOT}/lib/a.typ`;
    for (const answer of [
      { uri: target, range: at(4, 2) },
      [{ targetUri: target, targetRange: at(4, 0), targetSelectionRange: at(4, 2) }],
    ]) {
      clearGotoSource();
      await goToDefinition(await attached("#greet()", { "textDocument/definition": answer }));
      expect(gotoSourceIntent()).toMatchObject({ relPath: "lib/a.typ", line: 5 });
    }
  });

  it("says so when it is outside the project, or nowhere", async () => {
    const seen = pendingToasts().length;
    await goToDefinition(
      await attached("#x", {
        "textDocument/definition": { uri: "file:///C:/other/b.typ", range: at(0, 0) },
      }),
    );
    await goToDefinition(await attached("#x", { "textDocument/definition": null }));
    expect(gotoSourceIntent()).toBeNull();
    expect(newToasts(seen)).toEqual(["Defined outside this project", "No definition found"]);
  });
});

describe("format document", () => {
  it("applies the edits as one step and leaves the cursor in its place", async () => {
    const doc = "#f(a,b)\ntext\n#g(c,d)";
    const view = await attached(doc, {
      // The whole document sent back, as some servers do.
      "textDocument/formatting": [
        { range: { start: at(0, 0).start, end: at(2, 7).end }, newText: "#f(a, b)\ntext\n#g(c, d)" },
      ],
    });
    view.dispatch({ selection: { anchor: doc.indexOf("xt") } });
    await formatDocument(view);
    expect(view.state.doc.toString()).toBe("#f(a, b)\ntext\n#g(c, d)");
    expect(view.state.sliceDoc(view.state.selection.main.head).startsWith("xt")).toBe(true);
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("drops an answer for text that has changed since", async () => {
    const view = await attached("a", {
      "textDocument/formatting": [{ range: at(0, 0, 1), newText: "b" }],
    });
    const seen = pendingToasts().length;
    const done = formatDocument(view);
    view.dispatch({ changes: { from: 1, insert: "c" } });
    await done;
    expect(view.state.doc.toString()).toBe("ac");
    expect(newToasts(seen)).toEqual(["Nothing was formatted"]);
  });
});
