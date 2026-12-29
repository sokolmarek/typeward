/**
 * App-wide toast surface. Owns the Kobalte Toast rendering (which provides an
 * `aria-live` region for free) and drains the dependency-free toast queue in
 * `~/lib/toast` — so the imperative `notify*` service stays Kobalte-free and
 * callable from stores/commands/lib without pulling this rendering stack.
 *
 * Mount `<Toaster />` once at the App root. `notifyError` is re-exported here
 * for existing component-layer callers.
 */

import { Toast, toaster } from "@kobalte/core/toast";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import { Dynamic } from "solid-js/web";

import { t } from "~/i18n";
import { pendingToasts, type ToastKind, type ToastRequest } from "~/lib/toast";
import { isTabletLayout } from "~/stores/layout-mode";

export { notifyError, errorText } from "~/lib/toast";

const KIND: Record<ToastKind, { icon: Component<{ class?: string }>; color: string }> = {
  error: { icon: AlertTriangle, color: "var(--color-err)" },
  info: { icon: Info, color: "var(--color-accent-1)" },
  success: { icon: CheckCircle2, color: "var(--color-accent-1)" },
};

const CopyErrorButton: Component<{ text: string }> = (props) => {
  const [state, setState] = createSignal<"idle" | "copied" | "failed">("idle");
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const flash = (next: "copied" | "failed") => {
    setState(next);
    clearTimeout(timer);
    timer = setTimeout(() => setState("idle"), 1500);
  };
  return (
    <button
      type="button"
      class="lift rounded px-1.5 py-0.5 text-xs text-fg-3 hover:bg-[var(--color-control-fill)] hover:text-fg-1"
      onClick={() => {
        // Clipboard writes go through the Tauri plugin — the webview's async
        // clipboard API is unreliable on WebKitGTK (see base-actions.ts).
        void import("@tauri-apps/plugin-clipboard-manager")
          .then(({ writeText }) => writeText(props.text))
          .then(() => flash("copied"))
          .catch(() => flash("failed"));
      }}
    >
      {state() === "copied" ? t("Copied") : state() === "failed" ? t("Copy failed") : t("Copy")}
    </button>
  );
};

/** Closes its toast once the question the toast asks has been settled. */
const DismissWhen: Component<{ settled: () => boolean; toastId: number }> = (props) => {
  createEffect(() => {
    if (props.settled()) toaster.dismiss(props.toastId);
  });
  return null;
};

function show(toast: ToastRequest): void {
  const { kind, title, description, actions = [], until } = toast;
  const meta = KIND[kind];
  toaster.show((props) => (
    <Toast
      toastId={props.toastId}
      // Errors stay until the user dismisses them — a 7s window gave no time
      // to read (let alone copy) an IPC failure detail.
      persistent={kind === "error" || !!until}
      priority={kind === "error" ? "high" : "low"}
      duration={4000}
      class="glass"
      style={{
        display: "flex",
        "align-items": "flex-start",
        gap: "10px",
        padding: "12px 12px 12px 14px",
        "border-radius": "12px",
        background: "var(--color-popover-bg)",
        "border-left": `3px solid ${meta.color}`,
      }}
    >
      <Show when={until}>
        {(settled) => <DismissWhen settled={settled()} toastId={props.toastId} />}
      </Show>
      <span style={{ color: meta.color, "flex-shrink": "0", "margin-top": "1px" }}>
        <Dynamic component={meta.icon} class="ui-icon-sm" />
      </span>
      <div class="min-w-0 flex-1">
        <Toast.Title class="text-sm font-medium text-fg-1">
          {title}
        </Toast.Title>
        <Show when={description}>
          <Toast.Description class="mt-0.5 select-text break-words text-xs text-fg-3">
            {description}
          </Toast.Description>
        </Show>
        <Show when={actions.length > 0 || kind === "error"}>
          <div class="-mb-0.5 -ml-1.5 mt-1 flex items-center gap-1">
            <For each={actions}>
              {(action) => (
                <button
                  type="button"
                  class="lift rounded px-1.5 py-0.5 text-xs font-medium text-[var(--color-accent-1)] hover:bg-[var(--color-control-fill)]"
                  onClick={() => {
                    action.run();
                    toaster.dismiss(props.toastId);
                  }}
                >
                  {action.label}
                </button>
              )}
            </For>
            <Show when={kind === "error"}>
              <CopyErrorButton
                text={description ? `${title}\n${description}` : title}
              />
            </Show>
          </div>
        </Show>
      </div>
      <Toast.CloseButton
        class="lift -m-1 flex-shrink-0 rounded p-1 text-fg-3 hover:text-fg-1"
        aria-label={t("Dismiss notification")}
      >
        <X class="ui-icon-sm" />
      </Toast.CloseButton>
    </Toast>
  ));
}

export const Toaster: Component = () => {
  // Drain the pure toast queue into Kobalte. Track the last id shown so each
  // request renders exactly once even though the signal carries a rolling
  // window of recent entries.
  let lastShown = 0;
  createEffect(() => {
    for (const toast of pendingToasts()) {
      if (toast.id > lastShown) {
        lastShown = toast.id;
        show(toast);
      }
    }
  });

  return (
    // Kobalte's default visible limit is 3; with persistent error toasts a
    // burst of failures would starve every later toast (incl. Undo actions)
    // behind undismissed errors. 8 keeps the region drainable.
    // Kobalte puts the keys that go there in place of "{hotkey}".
    <Toast.Region limit={8} aria-label={t("Notifications ({hotkey})", { hotkey: "{hotkey}" })}>
      <Toast.List
        class="scroll"
        style={{
          position: "fixed",
          // Clear of the bar with everything on it in the tablet layout.
          bottom: `calc(${isTabletLayout() ? 68 : 16}px + var(--safe-bottom))`,
          right: "16px",
          "z-index": "9999",
          display: "flex",
          "flex-direction": "column",
          gap: "8px",
          width: "min(380px, calc(100vw - 32px))",
          "max-height": "calc(100dvh - 32px - var(--safe-top) - var(--safe-bottom))",
          margin: "0",
          padding: "0",
          "list-style": "none",
          outline: "none",
          overflow: "hidden",
        }}
      />
    </Toast.Region>
  );
};
