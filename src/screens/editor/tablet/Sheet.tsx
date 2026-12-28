import type { ParentComponent } from "solid-js";
import { Show, createEffect, on, onCleanup } from "solid-js";
import { installDismiss } from "~/lib/dismiss";
import { type Panel, openPanel, showPanel } from "./state";

/** Opaque: a sheet lies over text, which would show through behind small print. */
export const SHEET_BACKGROUND =
  "linear-gradient(var(--color-popover-bg), var(--color-popover-bg)), var(--color-bg-base)";

/**
 * The frame of everything that opens from the bar. It ends above the bar, which
 * stays in use, so the button that opened it closes it as well. What is behind a
 * dimmed one cannot be reached; without `dim` a tap beside it closes it.
 */
export const Sheet: ParentComponent<{
  panel: Panel;
  label: string;
  /** Place and size. */
  class: string;
  dim?: boolean;
}> = (props) => (
  <Show when={openPanel() === props.panel}>
    <Opened {...props} />
  </Show>
);

const Opened: ParentComponent<{ panel: Panel; label: string; class: string; dim?: boolean }> = (
  props,
) => {
  let sheet!: HTMLDivElement;
  const close = () => showPanel(null);
  /** A menu or a dialog that was opened in the sheet closes before it does. */
  const covered = () =>
    [...document.querySelectorAll('[role="menu"], [role="dialog"], [role="alertdialog"]')].some(
      (el) => el !== sheet && el.getClientRects().length > 0,
    );
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || covered()) return;
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKeyDown);
  onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  if (!props.dim) {
    installDismiss(
      () => sheet,
      () => !covered(),
      close,
      { ignoreSelector: `[data-opens="${props.panel}"]` },
    );
  }

  // The keyboard goes away with the focus, and the sheet gets its room.
  createEffect(
    on(
      () => props.panel,
      () => requestAnimationFrame(() => {
        if (!sheet.contains(document.activeElement)) sheet.focus({ preventScroll: true });
      }),
    ),
  );
  onCleanup(() => {
    const { activeElement } = document;
    if (activeElement && activeElement !== document.body && !sheet.contains(activeElement)) return;
    document.querySelector<HTMLElement>(`[data-opens="${props.panel}"]`)?.focus();
  });

  return (
    <>
      <Show when={props.dim}>
        <div
          class="absolute inset-0 z-30 bg-[var(--color-overlay-scrim)]"
          onClick={close}
          aria-hidden
        />
      </Show>
      <div
        ref={sheet}
        role="dialog"
        aria-label={props.label}
        tabindex={-1}
        class={`absolute z-40 flex max-w-[calc(100%-16px)] flex-col overflow-hidden rounded-2xl border border-glass-stroke shadow-2xl outline-none ${props.class}`}
        style={{ background: SHEET_BACKGROUND }}
      >
        {props.children}
      </div>
    </>
  );
};
