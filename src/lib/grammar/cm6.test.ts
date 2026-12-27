import { forEachDiagnostic, type Diagnostic } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GrammarDiagnostic } from "~/ipc";

// A checker that knows no word starting with "x", like the real one apart from
// its dictionary: it remembers what it was told, and tells apart nothing else.
const backend = vi.hoisted(() => ({
  dictionary: new Set<string>(),
  ignored: new Set<string>(),
  checks: 0,
  diskFull: false,
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const write = () => {
    if (backend.diskFull) throw "There is not enough space on the disk. (os error 112)";
  };
  return ipcMock({
    loadSettings: vi.fn(async () => Promise.reject(new Error("no IPC"))),
    saveSettings: vi.fn(async () => undefined),
    grammarCheck: vi.fn(async (text: string, file: string) => {
      backend.checks += 1;
      return text.split("\n").flatMap((line, row) =>
        [...line.matchAll(/\bx\w*/g)]
          .filter(([word]) => !backend.dictionary.has(word) && !backend.ignored.has(`h-${word}`))
          .map(
            (match): GrammarDiagnostic => ({
              severity: "warning",
              message: `Unknown word: ${match[0]}`,
              file,
              line: row + 1,
              col: match.index + 1,
              endLine: row + 1,
              endCol: match.index + 1 + match[0].length,
              source: "harper",
              replacements: ["fixed", ""],
              kind: "Spelling",
              word: match[0],
              contextHash: `h-${match[0]}`,
            }),
          ),
      );
    }),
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

const { harperLinter } = await import("./cm6");
const { pendingToasts } = await import("~/lib/toast");
const { clearGrammarDiagnostics, grammarTotalCount } = await import("~/stores/grammar-store");

const views: EditorView[] = [];

async function open(doc: string, file = "main.tex"): Promise<EditorView> {
  const view = new EditorView({
    doc,
    extensions: [harperLinter({ syntax: "latex", file })],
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
  clearGrammarDiagnostics();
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

  it("offers to remove text when that is the fix", async () => {
    const view = await open("an xylo");
    choose(view, "Remove");
    expect(view.state.doc.toString()).toBe("an ");
  });
});
