import { fireEvent, render, screen } from "@solidjs/testing-library";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestAiAction_, setRequestAiAction } from "~/commands/palette-store";
import { openFile, resetTabs } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { AiActionDialog } from "./AiActionDialog";

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock({ saveSettings: async () => undefined }));

// jsdom has no layout, and scrolling to the cursor asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const draft = (presetResult: string) =>
  setRequestAiAction({
    actionId: "ai.continueWriting",
    kind: "continue",
    label: "Continue writing",
    messages: [],
    snapshot: { from: 0, to: 0, text: "" },
    presetResult,
    generation: 1,
  });

describe("AiActionDialog", () => {
  beforeEach(() => {
    resetTabs();
    setActiveEditorView(null);
  });

  it("keeps the draft when there is no file to insert it into", async () => {
    render(() => <AiActionDialog />);
    draft("A new sentence.");
    await fireEvent.click(await screen.findByText("Insert at cursor"));
    expect(requestAiAction_()).not.toBeNull();

    openFile({ path: "/p/a.tex", relPath: "a.tex", content: "", dirty: false });
    const view = new EditorView();
    setActiveEditorView(view);
    await fireEvent.click(screen.getByText("Insert at cursor"));
    expect(view.state.doc.toString()).toBe("A new sentence.");
    expect(requestAiAction_()).toBeNull();
  });
});
