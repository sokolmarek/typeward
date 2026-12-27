import { render } from "@solidjs/testing-library";
import { undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";

import { CodeMirror } from "./CodeMirror";

const mount = (initial: string) => {
  const [value, setValue] = createSignal(initial);
  // The store's side of the loop: what the editor emits comes back as `value`.
  const onChange = vi.fn((text: string) => setValue(text));
  let view!: EditorView;
  render(() => (
    <CodeMirror value={value()} onChange={onChange} onReady={(v) => (view = v)} />
  ));
  return { view, setValue, onChange, text: () => view.state.doc.toString() };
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
