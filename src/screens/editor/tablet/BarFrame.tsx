import type { ParentComponent } from "solid-js";
import { createEffect, on } from "solid-js";
import { hasKeyboard, softKeyboardOpen } from "~/stores/viewport-store";

export const BAR_BACKGROUND =
  "linear-gradient(var(--color-topbar-bg), var(--color-topbar-bg)), var(--color-bg-base)";

/** Back closes the keyboard and leaves the focus in the text. The next tap on
 *  anything that keeps it there would open the keyboard again. */
let putAway = false;

/** A tap on the bar leaves the focus in the text, or the keyboard would close. */
export const keepFocus = (e: MouseEvent): void => {
  if ((e.target as Element).closest("input, textarea")) return;
  if (!putAway || hasKeyboard()) e.preventDefault();
  putAway = false;
};

/** The bar at the bottom edge, or right above the on-screen keyboard. */
export const BarFrame: ParentComponent<{
  label: string;
  ref?: (el: HTMLDivElement) => void;
}> = (props) => {
  createEffect(on(softKeyboardOpen, (open) => (putAway = !open), { defer: true }));
  return (
    <div
      ref={(el) => props.ref?.(el)}
      role="toolbar"
      aria-label={props.label}
      data-tablet-bar
      class="relative z-50 flex flex-shrink-0 items-center gap-1 overflow-hidden border-t border-glass-stroke px-2"
      style={{
        background: BAR_BACKGROUND,
        height: softKeyboardOpen() ? "52px" : "calc(56px + var(--safe-bottom))",
        "padding-bottom": softKeyboardOpen() ? undefined : "var(--safe-bottom)",
      }}
      onMouseDown={keepFocus}
    >
      {props.children}
    </div>
  );
};
