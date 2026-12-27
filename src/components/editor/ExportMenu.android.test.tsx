import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

const h = vi.hoisted(() => ({
  exported: [] as string[],
  shared: [] as string[],
  result: async (): Promise<boolean> => true,
  toasts: [] as string[],
}));

vi.mock("~/lib/toast", () => ({
  notifySuccess: (title: string) => h.toasts.push(title),
  notifyInfo: () => {},
  notifyError: () => {},
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    saveSettings: async () => {},
    exportFile: async (root, rel, name) => {
      h.exported.push(`${root} | ${rel} | ${name}`);
      return h.result();
    },
    sharePdf: async (root, rel, name) => {
      h.shared.push(`${root} | ${rel} | ${name}`);
    },
  });
});

import { ExportMenu } from "~/components/editor/ExportMenu";
import { setProject } from "~/stores/editor-store";

beforeEach(() => {
  vi.spyOn(globalThis.navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 15)");
  for (const list of [h.exported, h.shared, h.toasts]) list.length = 0;
  h.result = async () => true;
  setProject({ rootPath: "/p/thesis", rootFile: "main.tex", name: "My thesis" } as Project);
});
afterEach(() => vi.restoreAllMocks());

const choose = async (row: RegExp) => {
  render(() => <ExportMenu pdfPath="/p/thesis/build/main.pdf" />);
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: row }));
};

describe("exporting on a tablet", () => {
  it("saves the PDF through the backend and says so", async () => {
    await choose(/^Export PDF/);
    await waitFor(() => expect(h.toasts).toEqual(["Saved main.pdf"]));
    expect(h.exported).toEqual(["/p/thesis | build/main.pdf | main.pdf"]);
  });

  it("claims nothing when no place was picked", async () => {
    h.result = async () => false;
    await choose(/^Export PDF/);
    const row = () => screen.getByRole<HTMLButtonElement>("menuitem", { name: /^Export PDF/ });
    await waitFor(() => expect(row().disabled).toBe(false));
    expect(h.exported).toHaveLength(1);
    expect(h.toasts).toEqual([]);
  });

  it("shows why saving failed", async () => {
    h.result = () => Promise.reject("No space left on device");
    await choose(/^Export PDF/);
    await screen.findByText("No space left on device");
    expect(h.toasts).toEqual([]);
  });

  it.each([
    // The pane of a tablet held upright, and one with room for the menu.
    { pane: [680, 891], button: 721, left: 688, width: 195 },
    { pane: [1000, 1430], button: 1147, left: 1147, width: 260 },
  ])("keeps the menu inside a preview pane at $pane", async ({ pane, button, left, width }) => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const bar = this.getAttribute("role") === "toolbar";
      return (bar ? { left: pane[0], right: pane[1] } : { left: button, right: button }) as DOMRect;
    });
    render(() => (
      <div role="toolbar">
        <ExportMenu pdfPath="/p/thesis/build/main.pdf" />
      </div>
    ));
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    const { style } = await screen.findByRole("menu");
    expect(button + parseFloat(style.left)).toBe(left);
    expect(parseFloat(style.width)).toBe(width);
  });

  it("shares the PDF under the name of the project", async () => {
    await choose(/^Share PDF/);
    await waitFor(() => expect(h.shared).toEqual(["/p/thesis | build/main.pdf | My thesis.pdf"]));
  });
});
