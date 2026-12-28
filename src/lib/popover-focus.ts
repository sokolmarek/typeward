import { createEffect } from "solid-js";

/**
 * Keyboard focus for the popovers this app draws itself: into the popover when
 * it opens, and back to where it was when it closes. A popover unmounts with
 * the focus inside, which leaves it on `<body>`, and Tab starts from the top.
 *
 * Call it once during component setup. `initial` picks what gets the focus.
 */
export function usePopoverFocus(
  isOpen: () => boolean,
  getContainer: () => HTMLElement | undefined,
  initial: (container: HTMLElement) => HTMLElement | null | undefined,
): void {
  let restoreTo: HTMLElement | null = null;
  createEffect(() => {
    if (isOpen()) {
      restoreTo =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      requestAnimationFrame(() => {
        const container = getContainer();
        if (container) initial(container)?.focus();
      });
      return;
    }
    // Only when the focus is still inside the popover or already fell to
    // <body>: a click elsewhere that closed it (into the document, for
    // example) must keep the focus it got.
    const active = document.activeElement;
    const focusIsLoose =
      !active || active === document.body || getContainer()?.contains(active);
    if (focusIsLoose && restoreTo?.isConnected) restoreTo.focus();
    restoreTo = null;
  });
}
