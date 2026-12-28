import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { EditorView } from "@codemirror/view";
import { createSignal, Show, type JSX } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { Dialog } from "./Dialog";

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock());

const open = (body: () => JSX.Element) => {
  const [isOpen, setOpen] = createSignal(false);
  render(() => (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog open={isOpen()} onOpenChange={setOpen} title="Rename">
        {body()}
      </Dialog>
    </>
  ));
  const trigger = screen.getByText("Open");
  trigger.focus();
  fireEvent.click(trigger);
};

describe("where the focus goes when a dialog closes", () => {
  it("is back where it was", async () => {
    open(() => <input type="text" aria-label="Name" />);
    const field = await screen.findByLabelText("Name");
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Open")));
  });

  it("is in the editor when what opened the dialog is gone", async () => {
    const view = new EditorView({ doc: "Text", parent: document.body });
    setActiveEditorView(view);
    open(() => <input type="text" aria-label="Name" />);
    const field = await screen.findByLabelText("Name");
    await waitFor(() => expect(document.activeElement).toBe(field));
    screen.getByText("Open").remove();
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(view.hasFocus).toBe(true));
    setActiveEditorView(null);
    view.destroy();
  });
});

describe("a control that takes the focus with it", () => {
  // Tab would go on in the page behind the dialog.
  it("leaves the focus in the dialog", async () => {
    const [stopped, setStopped] = createSignal(false);
    const [busy, setBusy] = createSignal(false);
    open(() => (
      <>
        <button disabled={busy()} onClick={() => setBusy(true)}>
          Save
        </button>
        <Show when={!stopped()}>
          <button onClick={() => setStopped(true)}>Stop</button>
        </Show>
      </>
    ));
    const close = await screen.findByLabelText("Close dialog");
    await waitFor(() => expect(document.activeElement).toBe(close));
    for (const name of ["Stop", "Save"]) {
      const control = await screen.findByText(name);
      control.focus();
      fireEvent.click(control);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog")));
    }
  });
});

describe("where a dialog starts", () => {
  it("puts the cursor into the first text field and selects what it holds", async () => {
    open(() => (
      <>
        <input type="checkbox" aria-label="Keep a copy" />
        <input type="text" aria-label="Name" value="chapter" />
      </>
    ));
    const field = await screen.findByLabelText<HTMLInputElement>("Name");
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)).toBe("chapter");
  });

  it("prefers the field that asks for it", async () => {
    open(() => (
      <>
        <input type="text" aria-label="Filter" />
        <input type="text" aria-label="Address" autofocus />
      </>
    ));
    const field = await screen.findByLabelText("Address");
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it("leaves a dialog without a text field on its first control", async () => {
    open(() => <p>Are you sure?</p>);
    const close = await screen.findByLabelText("Close dialog");
    await waitFor(() => expect(document.activeElement).toBe(close));
  });
});

describe("where a dialog leaves the keyboard", () => {
  it("goes back to the control that opened it", async () => {
    open(() => <input type="text" aria-label="Name" />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Open")));
  });
});
