import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    saveSettings: vi.fn(async () => undefined),
    isDesktop: vi.fn(() => true),
  }),
);

import { editorLayout, previewDetached, setEditorLayout, setPreviewDetached } from "~/stores/ui-store";
import { __setViewportWidthForTest } from "~/stores/viewport-store";
import { LayoutMenu } from "./LayoutMenu";

const offered = () => screen.getAllByRole("listbox").map((l) => l.getAttribute("aria-label"));
const openMenu = () => {
  render(() => <LayoutMenu />);
  fireEvent.click(screen.getByRole("button", { name: "Layout" }));
};

afterEach(() => {
  cleanup();
  __setViewportWidthForTest(1024);
  setPreviewDetached(false);
  setEditorLayout("split");
});

it("takes the preview back into the window for a layout of the window", () => {
  setPreviewDetached(true);
  openMenu();
  expect(offered()).toEqual(["Pane layout", "Logs"]);
  fireEvent.click(screen.getByRole("option", { name: /PDF only/ }));
  expect([editorLayout(), previewDetached()]).toEqual(["preview", false]);
});

it("offers no pane layout where the window decides it", () => {
  __setViewportWidthForTest(900);
  openMenu();
  expect(offered()).toEqual(["Logs"]);
  // The one thing that still needs doing there.
  setPreviewDetached(true);
  fireEvent.click(screen.getByRole("option", { name: /Reattach preview/ }));
  expect([editorLayout(), previewDetached()]).toEqual(["split", false]);
  expect(offered()).toEqual(["Logs"]);
});
