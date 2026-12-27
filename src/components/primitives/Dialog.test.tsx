import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal, type JSX } from "solid-js";
import { describe, expect, it } from "vitest";
import { Dialog } from "./Dialog";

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
