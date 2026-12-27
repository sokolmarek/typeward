import { forEachDiagnostic, linter, type Diagnostic } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GrammarDiagnostic } from "~/ipc";

// A checker that knows no word starting with "x" and wants every word starting
// with "y" gone. Like the real one, it remembers what it was told, and stops
// where its time runs out to go on the next time.
const backend = vi.hoisted(() => ({
  dictionary: new Set<string>(),
  ignored: new Set<string>(),
  checks: 0,
  linesPerCheck: Infinity,
  duration: 0,
  diskFull: false,
  languages: ["en"],
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const write = () => {
    if (backend.diskFull) throw "There is not enough space on the disk. (os error 112)";
  };
  return ipcMock({
    loadSettings: vi.fn(async () => Promise.reject(new Error("no IPC"))),
    saveSettings: vi.fn(async () => undefined),
    grammarCheck: vi.fn(async (_root: string | null, text: string, file: string) => {
      backend.checks += 1;
      const lines = text.split("\n");
      const done = backend.checks * backend.linesPerCheck;
      await new Promise((resolve) => setTimeout(resolve, backend.duration));
      const diagnostics = lines.slice(0, done).flatMap((line, row) =>
        [...line.matchAll(/\b[xy]\w*/g)]
          .filter(([word]) => !backend.dictionary.has(word) && !backend.ignored.has(`h-${word}`))
          .map((match) => ({ match, unknown: match[0].startsWith("x") }))
          .map(
            ({ match, unknown }): GrammarDiagnostic => ({
              severity: "warning",
              message: `Unknown word: ${match[0]}`,
              file,
              line: row + 1,
              col: match.index + 1,
              endLine: row + 1,
              endCol: match.index + 1 + match[0].length,
              source: "harper",
              replacements: unknown ? ["fixed"] : [""],
              kind: "Spelling",
              word: unknown ? match[0] : null,
              contextHash: `h-${match[0]}`,
            }),
          ),
      );
      return {
        diagnostics,
        languages: backend.languages,
        missing: [],
        unclear: false,
        complete: done >= lines.length,
      };
    }),
    spellSuggest: vi.fn(async (word: string) => [`${word.slice(1)}s`, "fixed"]),
    grammarAddWord: vi.fn(async (word: string) => {
      write();
      backend.dictionary.add(word);
    }),
    grammarIgnoreLint: vi.fn(async (hash: string) => {
      write();
      backend.ignored.add(hash);
    }),
  });
});

const ipc = await import("~/ipc");
const { harperLinter } = await import("./cm6");
const { pendingToasts } = await import("~/lib/toast");
const { clearGrammarReports, grammarReports, grammarTotalCount, setGrammarFileReport } =
  await import("~/stores/grammar-store");

const views: EditorView[] = [];

async function open(doc: string, file = "main.tex"): Promise<EditorView> {
  const view = new EditorView({
    doc,
    // The references of a LaTeX file have a linter of their own, which is quick.
    extensions: [harperLinter({ projectRoot: null, syntax: "latex", file }), linter(() => [])],
    parent: document.body,
  });
  views.push(view);
  await settle();
  return view;
}

const settle = () => vi.advanceTimersByTimeAsync(5000);

function underlined(view: EditorView): string[] {
  const words: string[] = [];
  forEachDiagnostic(view.state, (_d, from, to) => words.push(view.state.sliceDoc(from, to)));
  return words;
}

/** Click an action in the tooltip of the first underlined word. */
function choose(view: EditorView, name: string): void {
  let found: { diagnostic: Diagnostic; from: number; to: number } | undefined;
  forEachDiagnostic(view.state, (diagnostic, from, to) => {
    found ??= { diagnostic, from, to };
  });
  const action = found!.diagnostic.actions!.find((a) => a.name === name);
  if (!action) throw new Error(`no action ${name}`);
  action.apply(view, found!.from, found!.to);
}

beforeEach(() => {
  vi.useFakeTimers();
  backend.dictionary.clear();
  backend.ignored.clear();
  backend.checks = 0;
  backend.diskFull = false;
  backend.linesPerCheck = Infinity;
  backend.duration = 0;
  backend.languages = ["en"];
  clearGrammarReports();
});

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.useRealTimers();
});

describe("grammar underlines in the editor", () => {
  it("lets go of an ignored issue without another edit", async () => {
    const view = await open("an xylo and an xeno");
    expect(underlined(view)).toEqual(["xylo", "xeno"]);

    choose(view, "Ignore");
    expect(underlined(view)).toEqual(["xeno"]);

    await settle();
    expect(underlined(view)).toEqual(["xeno"]);
    expect(grammarTotalCount()).toBe(1);
  });

  it("lets go of a word added to the dictionary in every open file", async () => {
    const chapter = await open("one xylo", "chapter.tex");
    const view = await open("an xylo, twice xylo");

    choose(view, "Add to dictionary");
    await settle();

    expect(underlined(view)).toEqual([]);
    expect(underlined(chapter)).toEqual([]);
    expect(grammarTotalCount()).toBe(0);
  });

  it("says so when the dictionary cannot be written, and keeps the underline", async () => {
    const view = await open("an xylo");
    backend.diskFull = true;

    choose(view, "Add to dictionary");
    await settle();

    expect(underlined(view)).toEqual(["xylo"]);
    expect(pendingToasts().at(-1)).toMatchObject({
      kind: "error",
      description: "There is not enough space on the disk. (os error 112)",
    });
  });

  it("checks every file again once the document is in another language", async () => {
    const main = await open("an xylo");
    const chapter = await open("one xeno", "chapter.tex");
    // Its tab is open, but there is no editor for it at the moment.
    setGrammarFileReport({ ...grammarReports().get("main.tex")!, file: "far.tex" });

    // The words are right in Czech, which the main file has just declared.
    backend.languages = ["cs"];
    backend.dictionary.add("xylo").add("xeno");
    main.dispatch({ changes: { from: 0, insert: "babel " } });
    await settle();

    expect(underlined(chapter)).toEqual([]);
    expect([...grammarReports().keys()]).toEqual(["main.tex", "chapter.tex"]);
    expect(grammarTotalCount()).toBe(0);
    const { checks } = backend;
    await settle();
    expect(backend.checks).toBe(checks);
  });

  it("offers to remove text when that is the fix", async () => {
    const view = await open("an yes");
    choose(view, "Remove");
    expect(view.state.doc.toString()).toBe("an ");
  });

  it("goes on until a long file is done", async () => {
    backend.linesPerCheck = 1;
    const view = await open("xa\nxb\nxc");
    expect(underlined(view)).toEqual(["xa", "xb", "xc"]);

    const { checks } = backend;
    await settle();
    expect(backend.checks).toBe(checks);
  });

  it("keeps the underlines on screen for as long as a check takes", async () => {
    const view = await open("xa\nxb\nxc");
    backend.duration = 900;
    backend.linesPerCheck = 1;
    backend.checks = 2;
    view.dispatch({ changes: { from: 0, insert: "Now " } });
    for (let ms = 0; ms < 1200; ms += 100) {
      await vi.advanceTimersByTimeAsync(100);
      expect(underlined(view)).toEqual(["xa", "xb", "xc"]);
    }
    // The text moves on while it is checked.
    view.dispatch({ changes: { from: 0, to: 6, insert: "Then" } });
    await vi.advanceTimersByTimeAsync(700);
    view.dispatch({ changes: { from: 0, insert: "xd " } });
    expect(underlined(view)).toEqual(["xb", "xc"]);
    await settle();
    expect(underlined(view)).toEqual(["xd", "xb", "xc"]);
  });

  it("looks for corrections once the tooltip opens", async () => {
    const view = await open("an xylo and more");
    expect(ipc.spellSuggest).not.toHaveBeenCalled();

    const tooltip = document.createElement("div");
    forEachDiagnostic(view.state, (d) => tooltip.append(d.renderMessage!(view)));
    await settle();
    const buttons = [...tooltip.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["fixed", "ylos"]);

    // The text has moved since.
    view.dispatch({ changes: { from: 0, insert: "Now " } });
    buttons[1].click();
    expect(view.state.doc.toString()).toBe("Now an ylos and more");
  });
});
