import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // CodeMirror and the platform check read this once, while they load.
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (Linux; Android 17; Tablet) AppleWebKit/537.36 Chrome/151.0.0.0 Safari/537.36",
  });
});

import { insertNewline } from "@codemirror/commands";
import { EditorView, keymap } from "@codemirror/view";
import { androidModifierKeys } from "./android-keys";

// jsdom has no layout; CodeMirror measures the cursor after a change.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

let view: EditorView | undefined;
afterEach(() => view?.destroy());

const press = async (init: KeyboardEventInit, extensions = [androidModifierKeys]) => {
  view = new EditorView({
    doc: "text",
    extensions: [...extensions, keymap.of([{ key: "Enter", run: insertNewline }])],
    parent: document.body,
  });
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true, ...init }),
  );
  await new Promise((r) => setTimeout(r, 60));
  return view.state.doc.toString();
};

describe("Enter on Android", () => {
  it("types a line break on its own", async () => {
    expect(await press({})).toBe("\ntext");
  });

  it("types nothing together with Ctrl", async () => {
    expect(await press({ ctrlKey: true })).toBe("text");
  });

  it("still needs this extension", async () => {
    expect(await press({ ctrlKey: true }, [])).toBe("\ntext");
  });
});
