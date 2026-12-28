import { EditorView } from "@codemirror/view";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAiAction } from "~/integrations/ai/actions";
import type { ChatOptions } from "~/integrations/types";
import { setChatDraft } from "~/stores/ai-chat-store";
import { openFile } from "~/stores/editor-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { integrationsSettings, setIntegrationsSettings } from "~/stores/settings-store";
import { __setCoarsePointerForTest } from "~/stores/viewport-store";
import { AiView } from "./AiView";

vi.mock("~/ipc", async () =>
  (await import("~/test/ipc-mock")).ipcMock({
    loadSettings: async () => {
      throw new Error("no settings in tests");
    },
    saveSettings: async () => undefined,
  }),
);
vi.mock("~/integrations/ai/registry", () => ({
  activeProviderId: () => "ollama",
  activeProvider: () => ({
    id: "ollama",
    displayName: "Ollama (local)",
    models: async () => [{ id: "m", displayName: "m", supportsStreaming: true }],
    chat: async function* (_: unknown, opts: ChatOptions) {
      yield { delta: "One" };
      await new Promise((resolve) => opts.signal?.addEventListener("abort", resolve));
    },
  }),
}));
vi.mock("~/integrations/ai/capabilities", () => ({ modelSupportsImages: async () => false }));

describe("the composer", () => {
  afterEach(cleanup);

  it("keeps the focus when Send and Stop take each other's place", async () => {
    setChatDraft("Why?");
    const { getByPlaceholderText, findByText } = render(() => <AiView />);
    const composer = getByPlaceholderText("Ask the assistant…");
    for (const name of ["Send", "Stop"]) {
      const button = await findByText(name);
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(button.isConnected).toBe(false));
      expect(document.activeElement).toBe(composer);
    }
  });

  it("shows what can be done with an answer where nothing hovers", async () => {
    __setCoarsePointerForTest(true);
    try {
      setChatDraft("Why?");
      const { findByText, findAllByRole } = render(() => <AiView />);
      fireEvent.click(await findByText("Send"));
      const stop = await findByText("Stop");
      await findByText("One");
      fireEvent.click(stop);
      const [copy] = await findAllByRole("button", { name: "Copy message" });
      expect(copy.closest(".opacity-0")).toBeNull();
    } finally {
      __setCoarsePointerForTest(false);
    }
  });

  it("has the focus after asking about the selection, so typing does not replace it", async () => {
    const settings = integrationsSettings();
    setIntegrationsSettings({ ...settings, ai: { ...settings.ai, enabled: true } });
    openFile({ path: "/p/a.tex", relPath: "a.tex", content: "One. Two.", dirty: false });
    const view = new EditorView({
      doc: "One. Two.",
      selection: { anchor: 0, head: 4 },
      parent: document.body,
    });
    setActiveEditorView(view);
    const { getByPlaceholderText } = render(() => <AiView />);
    view.focus();

    runAiAction("ai.askSelection");
    // The menu that started the action hands the focus back.
    view.focus();
    const composer = getByPlaceholderText("Ask the assistant…") as HTMLTextAreaElement;
    await waitFor(() => expect(document.activeElement).toBe(composer));
    expect(composer.value).toBe("> One.\n\n");
    expect(composer.selectionStart).toBe(composer.value.length);
    view.destroy();
  });
});
