import Resizable from "corvu/resizable";
import type { Component } from "solid-js";
import { Show } from "solid-js";
import { t } from "~/i18n";
import type { createUserResize } from "~/lib/user-resize";
import { touchAffordances } from "~/stores/viewport-store";

/**
 * The gap between two panes, which resizes them. It is 6px wide, and it can be
 * grabbed beyond that on both sides: a little with a mouse, enough for a finger
 * on a touch screen, where a grip shows that there is something to take hold of.
 * It has to lie above the panes for that, because the second one is painted
 * after it.
 */
export const PaneHandle: Component<{
  label: string;
  resize: ReturnType<typeof createUserResize>;
  /** Back to the size the panes come with. */
  onReset: () => void;
}> = (props) => (
  <Resizable.Handle
    {...props.resize.handle}
    aria-label={props.label}
    title={touchAffordances() ? undefined : t("Drag to resize, double-click to reset")}
    onDblClick={() => props.onReset()}
    class="group relative z-10 w-[6px] shrink-0"
  >
    <span class={`absolute inset-y-0 ${touchAffordances() ? "-inset-x-[9px]" : "-inset-x-[3px]"}`} />
    <span class="absolute inset-x-px inset-y-2 rounded-sm transition group-hover:bg-[linear-gradient(180deg,var(--color-accent-1),var(--color-accent-2))] group-hover:opacity-70" />
    <Show when={touchAffordances()}>
      <span class="absolute left-px right-px top-1/2 h-12 -translate-y-1/2 rounded-full bg-[var(--color-fg-3)] opacity-60" />
    </Show>
  </Resizable.Handle>
);
