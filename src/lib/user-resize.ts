import { onCleanup } from "solid-js";

/**
 * Whether a person is moving a resize handle right now. corvu reports sizes it
 * worked out itself (first paint, a window that changes width, a minimum that
 * kicks in) through the same callback as a drag, and saving one of those
 * replaces the width the user chose.
 */
export function createUserResize() {
  let held = false;
  const release = () => {
    held = false;
  };
  const onPointerDown = () => {
    held = true;
    window.addEventListener("pointerup", release, { once: true });
    window.addEventListener("pointercancel", release, { once: true });
  };
  onCleanup(() => {
    window.removeEventListener("pointerup", release);
    window.removeEventListener("pointercancel", release);
  });
  return {
    active: () => held,
    /** Spread on the handle. Arrow keys move a focused one. */
    handle: {
      onPointerDown,
      onKeyDown: () => {
        held = true;
      },
      onKeyUp: release,
      onBlur: release,
    },
  };
}
