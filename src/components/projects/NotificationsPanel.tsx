import { Bell, CheckCircle2, Info, AlertTriangle, X as XIcon } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Show } from "solid-js";
import { t, tn } from "~/i18n";
import { installDismiss } from "~/lib/dismiss";
import { usePopoverFocus } from "~/lib/popover-focus";
import { isTabletLayout } from "~/stores/layout-mode";
import type { Notification } from "~/stores/notifications-store";
import { touchAffordances } from "~/stores/viewport-store";
import {
  clearNotifications,
  closeNotifications,
  dismissNotification,
  markAllNotificationsRead,
  notifOpen,
  notifications,
} from "~/stores/notifications-store";

/**
 * Right-side notifications drawer. Slides in from the right when open;
 * unmounts when closed. Animation honors the motion toggle (transitions are
 * neutered globally by `<html data-motion="reduced">`).
 *
 * The list, its persistence and the `pushNotification` producers live in
 * `stores/notifications-store.ts`; this file is only the rendering.
 */

/** Coarse relative stamp. The drawer is history, so minute precision is noise. */
function ago(ts: number): string {
  const mins = Math.floor((Date.now() - ts) / 60_000);
  if (mins < 1) return t("just now");
  if (mins < 60) return tn(mins, "{n}m ago", "{n}m ago");
  const hours = Math.floor(mins / 60);
  if (hours < 24) return tn(hours, "{n}h ago", "{n}h ago");
  const days = Math.floor(hours / 24);
  return days === 1 ? t("yesterday") : tn(days, "{n}d ago", "{n}d ago");
}

const HEADER_ACTION =
  "rounded px-1.5 py-1 text-xs text-fg-2 pointer-coarse:min-h-11 hover:bg-[var(--color-control-fill)] hover:text-fg-1";

export const NotificationsPanel: Component = () => {
  let panelRef: HTMLDivElement | undefined;
  // Close when clicking anywhere outside the drawer, except the bell toggle
  // (its own handler closes it, otherwise the two would fight and reopen).
  installDismiss(() => panelRef, () => notifOpen(), () => closeNotifications(), {
    ignoreSelector: "[data-notif-toggle]",
  });
  usePopoverFocus(notifOpen, () => panelRef, (panel) => panel);

  /** The button that was pressed goes away with what it removes. */
  const keepFocus = () => panelRef?.focus();

  return (
    <div
      ref={panelRef}
      role="region"
      aria-label={t("Notifications")}
      tabindex={-1}
      class="glass outline-none fixed right-2 z-40 flex flex-col overflow-hidden rounded-xl"
      style={{
        // Below the bar at the top, or above the one at the bottom.
        top: isTabletLayout() ? "calc(8px + var(--safe-top))" : "calc(60px + var(--safe-top))",
        bottom: isTabletLayout()
          ? "calc(64px + var(--safe-bottom))"
          : "max(0.5rem, var(--safe-bottom))",
        width: "min(26rem, calc(100vw - 1rem))",
        // Near-opaque like the other floating surfaces: a floating bare-glass
        // panel over live page content depends on backdrop-filter sampling
        // WebKit does not do reliably under transformed/faded ancestors.
        background: "var(--color-popover-bg)",
        transition:
          "transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 200ms ease",
        // `none`, not the identity translateX(0): a lingering transform keeps
        // a compositing layer alive, the case where WebKit samples a glass
        // panel's backdrop from the wrong region at rest.
        transform: notifOpen() ? "none" : "translateX(calc(100% + 12px))",
        opacity: notifOpen() ? undefined : "0",
        "pointer-events": notifOpen() ? "auto" : "none",
        "box-shadow":
          "var(--shadow-glass-drop), 0 0 0 1px var(--color-glass-stroke)",
      }}
      aria-hidden={!notifOpen()}
      // Hidden via transform/opacity, so its buttons would still be in the
      // tab order without inert (aria-hidden + focusable is a WCAG failure).
      inert={!notifOpen()}
    >
      <div class="flex h-[44px] flex-shrink-0 items-center gap-2 border-b border-glass-stroke px-3">
        <Bell size={14} style={{ color: "var(--color-accent-1)" }} />
        <span class="text-sm font-semibold text-fg-1">
          {t("Notifications")}
        </span>
        <span class="mono ml-1 rounded-full px-1.5 text-[10px] text-fg-3"
          style={{ background: "var(--color-control-fill)" }}>
          {notifications().length}
        </span>
        <div class="ml-auto flex items-center gap-0.5">
          <Show when={notifications().length > 0}>
            <button type="button" onClick={markAllNotificationsRead} class={HEADER_ACTION}>
              {t("Mark all read")}
            </button>
            <button
              type="button"
              onClick={() => {
                clearNotifications();
                keepFocus();
              }}
              class={HEADER_ACTION}
            >
              {t("Clear##all notifications")}
            </button>
          </Show>
        </div>
        <button
          type="button"
          onClick={closeNotifications}
          aria-label={t("Close notifications")}
          class={`lift flex items-center justify-center rounded hover:bg-[var(--color-control-fill-hover)] ${
            touchAffordances() ? "h-11 w-11" : "h-6 w-6"
          }`}
        >
          <XIcon size={12} class="text-fg-2" />
        </button>
      </div>

      <div class="min-h-0 flex-1 overflow-auto scroll p-2">
        <Show
          when={notifications().length > 0}
          fallback={
            <div class="grid h-full place-items-center text-sm text-fg-3">
              {t("Nothing here yet")}
            </div>
          }
        >
          <For each={notifications()}>
            {(n) => (
              <div class="glass-soft mb-1.5 flex items-start gap-2.5 rounded-lg p-2.5">
                <Icon kind={n.kind} />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5">
                    <span class="text-sm font-medium text-fg-1">
                      {n.title}
                    </span>
                    <Show when={!n.read}>
                      <span
                        class="h-1.5 w-1.5 rounded-full"
                        style={{ background: "var(--color-accent-1)" }}
                      />
                    </Show>
                  </div>
                  <Show when={n.body}>
                    <div class="mono mt-0.5 select-text text-xs leading-snug text-fg-3">
                      {n.body}
                    </div>
                  </Show>
                  <div class="mono mt-1 text-[10px] text-fg-3">{ago(n.ts)}</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    dismissNotification(n.id);
                    keepFocus();
                  }}
                  aria-label={t('Dismiss "{title}"', { title: n.title })}
                  class="lift flex h-6 w-6 pointer-coarse:min-h-11 pointer-coarse:min-w-11 items-center justify-center rounded hover:bg-[var(--color-control-fill-hover)]"
                >
                  <XIcon size={10} class="text-fg-3" />
                </button>
              </div>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
};

const Icon: Component<{ kind: Notification["kind"] }> = (props) => {
  const map: Record<Notification["kind"], { node: JSX.Element; tint: string }> = {
    info: { node: <Info size={13} />, tint: "var(--color-accent-2)" },
    ok: { node: <CheckCircle2 size={13} />, tint: "var(--color-ok)" },
    warn: { node: <AlertTriangle size={13} />, tint: "var(--color-warn)" },
    err: { node: <AlertTriangle size={13} />, tint: "var(--color-err)" },
  };
  const entry = map[props.kind];
  return (
    <span
      class="mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md"
      style={{ background: "var(--color-control-fill)", color: entry.tint }}
    >
      {entry.node}
    </span>
  );
};
