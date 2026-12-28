import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setNavigator } from "~/commands/palette-store";
import { setActiveEditorView } from "~/stores/editor-view-store";
import { setPreviousRoute } from "~/stores/nav-store";
import { closeNotifications, notifOpen, toggleNotifications } from "~/stores/notifications-store";
import { focusMode, toggleFocusMode } from "~/stores/ui-store";
import { goBack, installAndroidShell } from "./android-shell";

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

describe("the on-screen keyboard", () => {
  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
  const keyboard = (detail: boolean) =>
    window.dispatchEvent(new CustomEvent("typeward:keyboard", { detail }));

  it("does not cover the cursor, and does not hold the text there later", async () => {
    const view = new EditorView({ doc: "one\ntwo", parent: document.body });
    view.focus();
    setActiveEditorView(view);
    const uninstall = installAndroidShell();
    const dispatch = vi.spyOn(view, "dispatch");
    const now = vi.spyOn(performance, "now").mockReturnValue(5000);

    keyboard(true);
    await nextFrame();
    expect(dispatch).toHaveBeenCalledTimes(1);
    now.mockReturnValue(5300);
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(dispatch).toHaveBeenCalledTimes(2);

    now.mockReturnValue(9000);
    window.dispatchEvent(new Event("resize"));
    keyboard(false);
    await nextFrame();
    expect(dispatch).toHaveBeenCalledTimes(2);

    now.mockRestore();
    uninstall();
    setActiveEditorView(null);
    view.destroy();
  });
});
