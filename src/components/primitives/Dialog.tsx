import { Dialog as KDialog } from "@kobalte/core/dialog";
import { X } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { createEffect, createRenderEffect, on } from "solid-js";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: JSX.Element;
  /** Optional footer (e.g. confirm/cancel buttons). */
  footer?: JSX.Element;
  /** Tailwind width utility, e.g. "w-[480px]". */
  widthClass?: string;
  /** Opt out of the dirty guard: allow outside-click dismissal even after typing. */
  dismissableWhenDirty?: boolean;
  /** Prevent the default to put the focus elsewhere than where it came from. */
  onCloseAutoFocus?: (e: Event) => void;
}

const TEXT_FIELD =
  'textarea:not(:disabled), input:not(:disabled):not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="date"])';

/**
 * Start in the field the dialog is about. Kobalte takes the first control,
 * which is the Close button: a typed name went nowhere, and Enter closed the
 * dialog.
 */
const focusFirstField = (e: Event) => {
  const content = e.currentTarget as HTMLElement | null;
  const field =
    content?.querySelector<HTMLInputElement>("[autofocus]:not(:disabled)") ??
    content?.querySelector<HTMLInputElement | HTMLTextAreaElement>(TEXT_FIELD);
  if (!field) return;
  e.preventDefault();
  field.select?.();
  field.focus();
};

export const Dialog: Component<DialogProps> = (props) => {
  // A stray outside click was discarding typed template names/descriptions —
  // once any input event bubbles through the content, outside-pointer
  // dismissal is blocked. Escape and the X button still close (explicit
  // intent), and the flag resets on every open cycle.
  let dirty = false;
  createEffect(() => {
    if (props.open) dirty = false;
  });
  // Kobalte gives the focus back to the trigger, and these dialogs have none.
  // `open` is often an expression that runs again while the dialog stays open,
  // when the focus is inside it.
  let cameFrom: Element | null = null;
  createRenderEffect(
    on(
      () => props.open,
      (open, wasOpen) => {
        if (open && !wasOpen) cameFrom = document.activeElement;
      },
    ),
  );
  return (
    <KDialog open={props.open} onOpenChange={props.onOpenChange}>
      <KDialog.Portal>
        <KDialog.Overlay class="fixed inset-0 z-40 bg-[var(--color-overlay-scrim)] backdrop-blur-sm data-[expanded]:animate-in data-[expanded]:fade-in" />
        <div class="safe-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
          <KDialog.Content
            class={`glass rounded-xl ${props.widthClass ?? "w-[480px]"} max-h-full overflow-hidden flex flex-col`}
            // Near-opaque like every other floating surface (palette, menus,
            // tooltips): bare .glass fill is a ~4% film whose legibility
            // hangs entirely on backdrop-filter compositing — the stacked
            // blur-over-blur arrangement WebKit resolves unreliably.
            style={{ background: "var(--color-popover-bg)" }}
            onInput={() => {
              dirty = true;
            }}
            // Selects, checkboxes, and switches fire "change" without a
            // preceding "input", so both must arm the guard.
            onChange={() => {
              dirty = true;
            }}
            onOpenAutoFocus={focusFirstField}
            onCloseAutoFocus={(e) => {
              props.onCloseAutoFocus?.(e);
              if (e.defaultPrevented) return;
              if (cameFrom instanceof HTMLElement) cameFrom.focus({ preventScroll: true });
            }}
            onPointerDownOutside={(e) => {
              if (dirty && !props.dismissableWhenDirty) e.preventDefault();
            }}
          >
            <div class="flex items-start justify-between gap-3 border-b border-glass-stroke px-5 py-3.5">
              <div class="flex flex-col gap-0.5">
                <KDialog.Title class="text-base font-semibold tracking-tight text-fg-1">
                  {props.title}
                </KDialog.Title>
                {props.description ? (
                  <KDialog.Description class="text-sm text-fg-3">
                    {props.description}
                  </KDialog.Description>
                ) : null}
              </div>
              <KDialog.CloseButton
                aria-label="Close dialog"
                class="lift -m-2 rounded-md p-2 text-fg-3 hover:bg-[var(--color-control-fill)] hover:text-fg-1"
              >
                <X size={14} />
              </KDialog.CloseButton>
            </div>
            <div class="flex-1 overflow-auto scroll px-5 py-4">
              {props.children}
            </div>
            {props.footer ? (
              <div class="flex items-center justify-end gap-2 border-t border-glass-stroke px-5 py-3">
                {props.footer}
              </div>
            ) : null}
          </KDialog.Content>
        </div>
      </KDialog.Portal>
    </KDialog>
  );
};
