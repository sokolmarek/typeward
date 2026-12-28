import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock());

describe("a button that is busy", () => {
  const show = () => {
    const [busy, setBusy] = createSignal(false);
    const pressed = vi.fn(() => setBusy(true));
    const submitted = vi.fn((e: Event) => e.preventDefault());
    render(() => (
      <form onSubmit={submitted}>
        <Button type="submit" loading={busy()} disabled={busy()} onClick={pressed}>
          Save
        </Button>
      </form>
    ));
    const button = screen.getByRole("button", { name: "Save" });
    button.focus();
    return { button, pressed, submitted, setBusy };
  };

  it("keeps the focus, and does nothing until the work is done", () => {
    const { button, pressed, submitted, setBusy } = show();
    fireEvent.click(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(submitted).toHaveBeenCalledTimes(1);

    setBusy(false);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(button);
    expect(pressed).toHaveBeenCalledTimes(2);
  });

  it("still has the focus in a dialog when the work fails", async () => {
    const [busy, setBusy] = createSignal(false);
    render(() => (
      <Dialog open onOpenChange={() => {}} title="Clone">
        <Button loading={busy()} onClick={() => setBusy(true)}>
          Clone
        </Button>
      </Dialog>
    ));
    const button = await screen.findByRole("button", { name: "Clone" });
    const close = screen.getByLabelText("Close dialog");
    await waitFor(() => expect(document.activeElement).toBe(close));
    button.focus();
    fireEvent.click(button);
    // The dialog looks after a lost focus once the changes are in.
    await new Promise((r) => setTimeout(r, 0));
    setBusy(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(document.activeElement).toBe(button);
  });
});

it("a button that cannot be used is out of reach", () => {
  const pressed = vi.fn();
  render(() => (
    <Button disabled onClick={pressed}>
      Save
    </Button>
  ));
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(pressed).not.toHaveBeenCalled();
});
