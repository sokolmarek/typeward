import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { carets } from "./caret";

const page = document.documentElement;

/** What an animation does halfway. The last one of a name in the page counts. */
const halfway = (name: string) =>
  [...document.querySelectorAll("style")]
    .map((style) => style.textContent)
    .join("\n")
    .match(new RegExp(`@keyframes ${name} \\{[^@]*?50% \\{[^}]*\\}`, "g"))
    ?.at(-1)
    ?.match(/50% \{([^}]*)\}/)?.[1]
    .trim();

let view: EditorView;
const open = () => {
  view = new EditorView({ doc: "text", extensions: carets(), parent: document.body });
};

afterEach(() => {
  view.destroy();
  delete page.dataset.platform;
});

describe("the blinking caret", () => {
  // First, because the styles of an editor stay in the page.
  it("turns transparent where Chromium draws it", () => {
    open();
    expect(halfway("cm-blink")).toBe("opacity: 0;");
    expect(halfway("cm-blink2")).toBe("opacity: 0;");
  });

  it("is hidden on Linux, under both names that CodeMirror switches between", () => {
    page.dataset.platform = "linux";
    open();
    expect(halfway("cm-blink")).toBe("visibility: hidden;");
    expect(halfway("cm-blink2")).toBe("visibility: hidden;");

    // Each move starts the blinking again, so the caret stays in sight.
    const layer = view.dom.querySelector<HTMLElement>(".cm-cursorLayer")!;
    const names = [1, 2, 3].map((anchor) => {
      view.dispatch({ selection: { anchor } });
      return layer.style.animationName;
    });
    expect(names).toEqual(["cm-blink", "cm-blink2", "cm-blink"]);
    expect(layer.style.animationDuration).toBe("1200ms");
  });
});
