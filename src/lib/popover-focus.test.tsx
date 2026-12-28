import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { Show, createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({ saveSettings: async () => {} });
});

import { MemoryRouter, Route } from "@solidjs/router";
import type { LibrarySelection } from "~/components/projects/library-selection";
import { LibrarySidebar } from "~/components/projects/LibrarySidebar";
import { NotificationsPanel } from "~/components/projects/NotificationsPanel";
import { installDismiss } from "~/lib/dismiss";
import {
  clearNotifications,
  openNotifications,
  pushNotification,
} from "~/stores/notifications-store";
import { setSpaces } from "~/stores/workspace-store";
import { usePopoverFocus } from "./popover-focus";

const settle = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

describe("the focus around a popover", () => {
  const Popover = () => {
    const [open, setOpen] = createSignal(false);
    let root: HTMLDivElement | undefined;
    installDismiss(() => root, open, () => setOpen(false));
    usePopoverFocus(open, () => root, (el) => el.querySelector("input"));
    return (
      <>
        <input aria-label="Elsewhere" />
        <div ref={root}>
          <button onClick={() => setOpen((v) => !v)}>Open</button>
          <Show when={open()}>
            <input aria-label="Name" />
          </Show>
        </div>
      </>
    );
  };

  const open = async (): Promise<HTMLElement> => {
    render(() => <Popover />);
    const trigger = screen.getByText("Open");
    trigger.focus();
    fireEvent.click(trigger);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
    return trigger;
  };

  it("goes in when it opens, and back to the button on Escape", async () => {
    const trigger = await open();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("stays where a click outside put it", async () => {
    await open();
    const elsewhere = screen.getByLabelText("Elsewhere");
    elsewhere.focus();
    fireEvent.mouseDown(elsewhere);
    await settle();
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe("the library sidebar", () => {
  beforeEach(() => setSpaces([{ id: "s1", name: "Thesis", tint: "accent" }]));

  const show = (selection: LibrarySelection) =>
    render(() => (
      <MemoryRouter>
        <Route
          path="*"
          component={() => (
            <LibrarySidebar
              projects={[]}
              selection={selection}
              onSelect={() => {}}
              onNewProject={() => {}}
              onImport={() => {}}
            />
          )}
        />
      </MemoryRouter>
    ));

  it("moves the focus into the options of a space and back", async () => {
    show({ kind: "all" });
    const options = await screen.findByRole("button", { name: "Space options for Thesis" });
    options.focus();
    fireEvent.click(options);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Space name" })),
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(options);
  });

  it("says which list is shown", async () => {
    show({ kind: "space", id: "s1" });
    await screen.findByText("Thesis");
    const current = screen
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-current") === "page");
    expect(current.map((b) => b.textContent)).toEqual(["Thesis0"]);
  });
});

describe("the notifications drawer", () => {
  beforeEach(() => clearNotifications());

  it("takes the focus, and keeps it when a notification is dismissed", async () => {
    pushNotification({ kind: "err", title: "Compile failed", body: "" });
    render(() => <NotificationsPanel />);
    openNotifications();
    const drawer = await screen.findByRole("region", { name: "Notifications" });
    await waitFor(() => expect(document.activeElement).toBe(drawer));

    fireEvent.click(screen.getByRole("button", { name: 'Dismiss "Compile failed"' }));
    expect(screen.getByText("Nothing here yet")).toBeTruthy();
    expect(document.activeElement).toBe(drawer);
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });
});
