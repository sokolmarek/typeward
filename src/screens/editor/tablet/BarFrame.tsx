import type { ParentComponent } from "solid-js";
import { softKeyboardOpen } from "~/stores/viewport-store";

export const BAR_BACKGROUND =
  "linear-gradient(var(--color-topbar-bg), var(--color-topbar-bg)), var(--color-bg-base)";

/** A tap on the bar leaves the focus in the text, or the keyboard would close. */
export const keepFocus = (e: MouseEvent): void => {
  if (!(e.target as Element).closest("input, textarea")) e.preventDefault();
};

/** The bar at the bottom edge, or right above the on-screen keyboard. */
export const BarFrame: ParentComponent<{
  label: string;
  ref?: (el: HTMLDivElement) => void;
}> = (props) => (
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
