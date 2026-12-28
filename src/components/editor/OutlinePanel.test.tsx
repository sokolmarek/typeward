import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const parseOutline = vi.hoisted(() => vi.fn());
vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({}));
vi.mock("~/lib/outline/parse", async (original) => {
  const real = await original<typeof import("~/lib/outline/parse")>();
  parseOutline.mockImplementation(real.parseOutline);
  return { ...real, parseOutline };
});

import { activeFile, openFile, resetTabs, updateFileContentByPath } from "~/stores/editor-store";
import { OutlinePanel } from "./OutlinePanel";

describe("OutlinePanel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    openFile({ path: "/work/main.tex", relPath: "main.tex", content: "\\section{One}", dirty: false });
  });
  afterEach(() => {
    cleanup();
    resetTabs();
    vi.useRealTimers();
  });

  it("reads the file again after a pause, and not with every key", async () => {
    render(() => <OutlinePanel collapsed={false} onToggle={() => {}} />);
    await vi.advanceTimersByTimeAsync(600);
    const before = parseOutline.mock.calls.length;
    for (const text of ["\\section{One a}", "\\section{One ab}", "\\section{One abc}"]) {
      updateFileContentByPath(activeFile()!.path, text);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(parseOutline.mock.calls.length).toBe(before);
    await vi.advanceTimersByTimeAsync(600);
    expect(parseOutline.mock.calls.length).toBe(before + 1);
    expect(screen.getByText("One abc")).toBeTruthy();
  });
});
