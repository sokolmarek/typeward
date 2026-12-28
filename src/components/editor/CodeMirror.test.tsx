import { cleanup, render } from "@solidjs/testing-library";
import { redo, undo } from "@codemirror/commands";
import { foldedRanges } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EditorCommand } from "~/adapters/types";
import { installGlobalShortcuts, uninstallGlobalShortcuts } from "~/commands/keyboard";
import { _resetForTests, registerCommand } from "~/commands/registry";
import { msg } from "~/i18n";
import { foldAll } from "~/lib/editing/folding";
import { setShortcutOverrides } from "~/stores/shortcut-store";
import { CodeMirror } from "./CodeMirror";

afterEach(cleanup);

const mount = (initial: string, stashKey?: string) => {
  const [value, setValue] = createSignal(initial);
  // The store's side of the loop: what the editor emits comes back as `value`.
  const onChange = vi.fn((text: string) => setValue(text));
  let view!: EditorView;
  const inserted: string[] = [];
  const recordInserts = EditorView.updateListener.of((update) =>
    update.changes.iterChanges((_fromA, _toA, _fromB, _toB, text) => {
      inserted.push(text.toString());
    }),
  );
  render(() => (
    <CodeMirror
      value={value()}
      onChange={onChange}
      stashKey={stashKey}
      onReady={(v) => (view = v)}
      extraExtensions={[recordInserts]}
    />
  ));
  return {
    view,
    value,
    setValue,
    onChange,
    inserted,
    text: () => view.state.doc.toString(),
  };
};

const type = (view: EditorView, at: number, insert: string): void =>
  view.dispatch({ changes: { from: at, insert }, userEvent: "input" });

describe("text that changes outside the editor", () => {
  it("keeps the cursor on the text it was in", () => {
    const { view, setValue, onChange, text } = mount("intro\nbody\nend\n");
    view.dispatch({ selection: { anchor: "intro\nbo".length } });

    setValue("new intro line\nintro\nbody\nend\n");

    expect(text()).toBe("new intro line\nintro\nbody\nend\n");
    expect(view.state.selection.main.head).toBe("new intro line\nintro\nbo".length);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the cursor when the text changes both above and below it", () => {
    const { view, setValue, text } = mount("intro\nbody\nend\n");
    view.dispatch({ selection: { anchor: "intro\nbo".length } });

    setValue("new intro\nbody\nthe very end\n");

    expect(text()).toBe("new intro\nbody\nthe very end\n");
    expect(view.state.selection.main.head).toBe("new intro\nbo".length);
  });

  it("never splits a character that takes two code units", () => {
    // Half of one cannot be sent to a language server.
    const { setValue, inserted, text } = mount("a \u{1F600} b\n");
    setValue("a \u{1F601} b\n");
    expect(text()).toBe("a \u{1F601} b\n");
    expect(inserted).toEqual(["\u{1F601}"]);
  });

  it("shows text again that the editor itself once held", () => {
    const { view, setValue, text } = mount("a");
    type(view, 1, "b");
    setValue("pulled");
    setValue("ab");
    expect(text()).toBe("ab");
  });

  it("is not something undo takes back", () => {
    const { view, setValue, text } = mount("one\ntwo\n");
    type(view, 3, "!");
    setValue("one!\ntwo\nthree\n");
    undo(view);
    expect(text()).toBe("one\ntwo\nthree\n");
  });

  it("does not touch the document over line endings", () => {
    const { view, setValue, text } = mount("a\nb\n");
    view.dispatch({ selection: { anchor: 2 } });
    setValue("a\r\nb\r\n");
    expect(text()).toBe("a\nb\n");
    expect(view.state.selection.main.head).toBe(2);
  });
});

it("shows the text in the size and spacing of the settings", () => {
  const [size, setSize] = createSignal(18);
  let view!: EditorView;
  render(() => (
    <CodeMirror
      value="text"
      onChange={() => {}}
      fontSize={size()}
      lineHeight="1.8"
      onReady={(v) => (view = v)}
    />
  ));
  expect(getComputedStyle(view.dom).fontSize).toBe("18px");
  expect(getComputedStyle(view.contentDOM).lineHeight).toBe("32.4px");
  setSize(11);
  expect(getComputedStyle(view.dom).fontSize).toBe("11px");
});

describe("line endings", () => {
  it("stay CRLF in a CRLF file, on new lines too", () => {
    const { view, value } = mount("one\r\ntwo\r\n");
    type(view, 3, "!\nand");
    expect(value()).toBe("one!\r\nand\r\ntwo\r\n");
  });

  it("stay as they are around an edit in a file that mixes them", () => {
    const { view, value } = mount("a\r\nb\nc\r\nd\re\r\n");
    type(view, 2, "x\n");
    type(view, view.state.doc.length, "end");
    expect(value()).toBe("a\r\nx\r\nb\nc\r\nd\re\r\nend");
  });

  it("come back with the text that undo brings back", () => {
    const mixed = "a\r\nb\nc\r\nd\r\n";
    const { view, value } = mount(mixed);
    view.dispatch({ changes: { from: 1, to: 5, insert: "" }, userEvent: "delete" });
    expect(value()).toBe("a\r\nd\r\n");
    undo(view);
    expect(value()).toBe(mixed);
    redo(view);
    undo(view);
    expect(value()).toBe(mixed);
  });

  it("follow a version from outside that changes only them", () => {
    const { view, value, setValue, onChange } = mount("a\r\nb\r\n");
    setValue("a\nb\n");
    expect(onChange).not.toHaveBeenCalled();
    type(view, 1, "!");
    expect(value()).toBe("a!\nb\n");
  });

  it("do not cost a CRLF file its undo history on a remount", () => {
    const first = mount("a\r\nb\r\n", "/p/crlf.tex");
    type(first.view, 1, "!");
    const text = first.value();
    cleanup();

    const second = mount(text, "/p/crlf.tex");
    undo(second.view);
    expect(second.value()).toBe("a\r\nb\r\n");
  });
});

describe("keys that a command has too", () => {
  const press = (view: EditorView, init: KeyboardEventInit): KeyboardEvent => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    view.contentDOM.dispatchEvent(event);
    return event;
  };
  const ctrl = (key: string, more: KeyboardEventInit = {}): KeyboardEventInit => ({
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    ctrlKey: true,
    ...more,
  });
  const command = (id: string, shortcut: string, over: Partial<EditorCommand> = {}) => {
    const run = vi.fn();
    registerCommand({ id, title: msg("Test"), shortcut, scope: "editor", run, ...over });
    return run;
  };
  const doc = "\\textbf{one two}\nsecond line\n";

  beforeEach(() => {
    _resetForTests();
    setShortcutOverrides({});
    installGlobalShortcuts();
  });
  afterEach(() => {
    uninstallGlobalShortcuts();
    setShortcutOverrides({});
  });

  it("run the command and nothing in the editor", () => {
    const compile = command("latex.compile", "Mod+Enter");
    const { view, text } = mount(doc);
    press(view, ctrl("Enter"));
    expect(compile).toHaveBeenCalledTimes(1);
    expect(text()).toBe(doc);
  });

  it("do nothing at all while the command cannot run", () => {
    const bold = command("format.italic", "Mod+I", { when: () => false });
    const { view } = mount(doc);
    view.dispatch({ selection: { anchor: 9 } });
    expect(press(view, ctrl("i")).defaultPrevented).toBe(true);
    expect(bold).not.toHaveBeenCalled();
    expect(view.state.selection.main.empty).toBe(true);
  });

  it("follow the shortcut the user chose", () => {
    const italic = command("format.italic", "Mod+I");
    const { view, text } = mount(doc);
    view.dispatch({ selection: { anchor: 3 } });
    setShortcutOverrides({ "format.italic": "Mod+Shift+K" });

    // CodeMirror deletes the line with these keys.
    press(view, ctrl("K", { shiftKey: true }));
    expect(italic).toHaveBeenCalledTimes(1);
    expect(text()).toBe(doc);

    // And has the old ones to itself again, to select what is around.
    press(view, ctrl("i"));
    expect(italic).toHaveBeenCalledTimes(1);
    expect(view.state.selection.main.empty).toBe(false);
  });

  it("leave Escape to the editor unless a command uses it", () => {
    const close = command("core.closePalette", "Escape", { scope: "global", when: () => false });
    const { view } = mount(doc);
    view.dispatch({ selection: { anchor: 2, head: 6 } });
    press(view, { key: "Escape", code: "Escape" });
    expect(close).not.toHaveBeenCalled();
    expect(view.state.selection.main.empty).toBe(true);
  });

  describe("with Emacs bindings", () => {
    const emacs = async (initial: string) => {
      let view!: EditorView;
      render(() => (
        <CodeMirror
          value={initial}
          onChange={() => {}}
          keybindings="emacs"
          onReady={(v) => (view = v)}
        />
      ));
      await vi.waitFor(() =>
        expect(view.scrollDOM.classList.contains("cm-emacsMode")).toBe(true),
      );
      return view;
    };

    it("are the ones of Emacs", async () => {
      const bold = command("format.bold", "Mod+B");
      const save = command("core.save", "Mod+S");
      const view = await emacs("one two");
      view.dispatch({ selection: { anchor: 3 } });

      press(view, ctrl("b"));
      expect(view.state.selection.main.head).toBe(2);
      expect(bold).not.toHaveBeenCalled();

      press(view, ctrl("s"));
      expect(save).not.toHaveBeenCalled();
    });

    it("save with C-x C-s, once", async () => {
      const save = command("core.save", "Mod+S");
      const view = await emacs("text");
      press(view, ctrl("x"));
      press(view, ctrl("s"));
      expect(save).toHaveBeenCalledTimes(1);
      expect(view.state.doc.toString()).toBe("text");
    });

    it("still compile and open the command palette", async () => {
      const compile = command("typst.compile", "Mod+Enter");
      const palette = command("core.togglePalette", "Mod+K", { scope: "global" });
      const view = await emacs("one two");
      press(view, ctrl("Enter"));
      press(view, ctrl("k"));
      expect(compile).toHaveBeenCalledTimes(1);
      expect(palette).toHaveBeenCalledTimes(1);
      expect(view.state.doc.toString()).toBe("one two");

      // Moving the palette elsewhere gives the key back to Emacs.
      setShortcutOverrides({ "core.togglePalette": "Mod+Shift+P" });
      press(view, ctrl("k"));
      expect(palette).toHaveBeenCalledTimes(1);
      expect(view.state.doc.toString()).toBe("");
    });
  });
});

describe("folding", () => {
  const doc = "\\section{A}\none\ntwo\n\\section{B}\nthree\n";
  const folds = (view: EditorView): number => foldedRanges(view.state).size;

  it("is kept with the tab, and opens for a jump", () => {
    const first = mount(doc, "/p/fold.tex");
    foldAll(first.view);
    expect(folds(first.view)).toBe(2);
    expect(first.onChange).not.toHaveBeenCalled();
    cleanup();

    const second = mount(doc, "/p/fold.tex");
    expect(folds(second.view)).toBe(2);
    // A jump into the text opens it.
    second.view.dispatch({ selection: { anchor: doc.indexOf("two") } });
    expect(folds(second.view)).toBe(1);
  });
});

it("remembers where a tab in the background was scrolled to", async () => {
  const doc = "line\n".repeat(200);
  const first = mount(doc, "/p/scrolled.tex");
  const { scrollDOM } = first.view;
  let displayed = true;
  Object.defineProperty(scrollDOM, "clientHeight", { get: () => (displayed ? 300 : 0) });
  let top = 0;
  Object.defineProperty(scrollDOM, "scrollTop", {
    get: () => (displayed ? top : 0),
    set: (value: number) => {
      top = value;
    },
  });
  scrollDOM.scrollTop = 420;
  scrollDOM.dispatchEvent(new Event("scroll"));
  // Another tab comes to the front, and then the whole screen goes away.
  displayed = false;
  cleanup();

  const second = mount(doc, "/p/scrolled.tex");
  await vi.waitFor(() => expect(second.view.scrollDOM.scrollTop).toBe(420));
});
