import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setNavigator } from "~/commands/palette-store";
import { setPreviousRoute } from "~/stores/nav-store";
import { closeNotifications, notifOpen, toggleNotifications } from "~/stores/notifications-store";
import { focusMode, toggleFocusMode } from "~/stores/ui-store";
import { goBack } from "./android-shell";

const navigate = vi.fn();
const leave = vi.fn();

const visible = (el: HTMLElement) => {
  el.getClientRects = () => [{}] as unknown as DOMRectList;
  document.body.append(el);
  return el;
};

beforeEach(() => {
  navigate.mockClear();
  leave.mockClear();
  setNavigator(navigate);
  (globalThis as { TypewardShell?: unknown }).TypewardShell = {
    leave,
    setDarkBars: () => {},
  };
});

afterEach(() => {
  document.body.replaceChildren();
  delete (globalThis as { TypewardShell?: unknown }).TypewardShell;
});

describe("the back gesture", () => {
  it("closes what floats above the page before it leaves the screen", () => {
    const dialog = visible(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    const close = (e: KeyboardEvent) => e.key === "Escape" && dialog.remove();
    document.addEventListener("keydown", close);

    goBack("/editor");
    expect(dialog.isConnected).toBe(false);
    expect(navigate).not.toHaveBeenCalled();

    goBack("/editor");
    expect(navigate).toHaveBeenCalledWith("/projects");
    document.removeEventListener("keydown", close);
  });

  it("ignores a drawer that is mounted but closed", () => {
    const drawer = visible(document.createElement("div"));
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("inert", "");
    goBack("/projects");
    expect(leave).toHaveBeenCalledOnce();
  });

  it("stays when the focused element used the key itself", () => {
    const field = visible(document.createElement("div"));
    field.tabIndex = 0;
    field.addEventListener("keydown", (e) => e.preventDefault());
    field.focus();
    goBack("/settings");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("returns from settings to where they were opened", () => {
    setPreviousRoute("/editor?path=%2Fp");
    goBack("/settings");
    expect(navigate).toHaveBeenCalledWith("/editor?path=%2Fp");
    goBack("/settings");
    expect(navigate).toHaveBeenLastCalledWith("/projects");
  });

  it("ends focus mode and closes the notifications first", () => {
    toggleFocusMode();
    toggleNotifications();
    goBack("/editor");
    expect(notifOpen()).toBe(false);
    expect(focusMode()).toBe(true);
    goBack("/editor");
    expect(focusMode()).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    closeNotifications();
  });

  it("leaves the app from the library", () => {
    goBack("/projects");
    expect(leave).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });
});
