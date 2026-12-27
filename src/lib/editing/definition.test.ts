import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";
import { definitionOnClick, definitionSource } from "./definition";

const system = vi.hoisted(() => ({ isMac: false }));
vi.mock("~/lib/shortcuts", async (actual) => ({
  ...(await actual<object>()),
  get isMac() {
    return system.isMac;
  },
}));

// jsdom has no layout, and a click asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

it("follows a click with Ctrl, or with Cmd on a Mac, where Ctrl opens the menu", () => {
  const source = vi.fn(() => true);
  const view = new EditorView({
    doc: "x",
    extensions: [definitionOnClick, definitionSource.of(source)],
  });
  view.posAtCoords = (() => 0) as typeof view.posAtCoords;
  const click = (init: MouseEventInit): number => {
    source.mockClear();
    view.contentDOM.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, ...init }));
    return source.mock.calls.length;
  };
  expect([click({}), click({ ctrlKey: true }), click({ metaKey: true })]).toEqual([0, 1, 0]);
  system.isMac = true;
  expect([click({}), click({ ctrlKey: true }), click({ metaKey: true })]).toEqual([0, 0, 1]);
});
