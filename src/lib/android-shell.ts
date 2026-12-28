import { createEffect, createRoot } from "solid-js";
import { navigateTo } from "~/commands/palette-store";
import { inBackground } from "~/lib/in-background";
import { recordError } from "~/lib/telemetry";
import { previousRoute, setPreviousRoute } from "~/stores/nav-store";
import { focusMode, toggleFocusMode } from "~/stores/ui-store";
import { closeNotifications, notifOpen } from "~/stores/notifications-store";
import { setSoftKeyboardOpen } from "~/stores/viewport-store";
import { isDarkTheme, theme } from "~/themes/theme-store";

/** Added to the page by MainActivity.kt. */
interface NativeShell {
  setDarkBars(dark: boolean): void;
  leave(): void;
}

const nativeShell = (): NativeShell | undefined =>
  (globalThis as { TypewardShell?: NativeShell }).TypewardShell;

const OVERLAYS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [data-popper-positioner], .cm-tooltip-autocomplete';

const overlayOpen = (): boolean =>
  [...document.querySelectorAll<HTMLElement>(OVERLAYS)].some(
    (el) => el.getClientRects().length > 0 && !el.closest("[inert]"),
  );

/** Press Escape for the user. True when something on the page took it. */
function escapeTaken(): boolean {
  const open = overlayOpen();
  let reachedWindow = false;
  const onWindow = () => {
    reachedWindow = true;
  };
  window.addEventListener("keydown", onWindow, { once: true });
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    code: "Escape",
    bubbles: true,
    cancelable: true,
  });
  (document.activeElement ?? document.body).dispatchEvent(event);
  window.removeEventListener("keydown", onWindow);
  return open || event.defaultPrevented || !reachedWindow;
}

/**
 * The back gesture goes one level up: whatever floats above the page, then the
 * screen, then out of the app. The router's history is no guide, because it
 * holds every screen in the order visited.
 */
export function goBack(path: string = window.location.pathname): void {
  if (escapeTaken()) return;
  if (notifOpen()) {
    closeNotifications();
    return;
  }
  if (path.startsWith("/editor") && focusMode()) {
    toggleFocusMode();
    return;
  }
  if (path.startsWith("/settings")) {
    const target = previousRoute() ?? "/projects";
    setPreviousRoute(null);
    navigateTo(target);
    return;
  }
  if (path.startsWith("/editor")) {
    navigateTo("/projects");
    return;
  }
  nativeShell()?.leave();
}

export function installAndroidShell(): () => void {
  const onKeyboard = (e: Event) =>
    setSoftKeyboardOpen((e as CustomEvent<boolean>).detail === true);
  window.addEventListener("typeward:keyboard", onKeyboard);

  const disposeBars = createRoot((dispose) => {
    createEffect(() => nativeShell()?.setDarkBars(isDarkTheme(theme())));
    return dispose;
  });

  let removeBack: (() => void) | undefined;
  let disposed = false;
  inBackground(async () => {
    try {
      const { onBackButtonPress } = await import("@tauri-apps/api/app");
      const listener = await onBackButtonPress(() => goBack());
      if (disposed) inBackground(listener.unregister());
      else removeBack = () => inBackground(listener.unregister());
    } catch (e) {
      recordError("android-shell", "listening for the back gesture failed", e);
    }
  });

  return () => {
    disposed = true;
    window.removeEventListener("typeward:keyboard", onKeyboard);
    disposeBars();
    removeBack?.();
  };
}
