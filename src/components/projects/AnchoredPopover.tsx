import type { JSX, ParentComponent } from "solid-js";
import { createSignal, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { installDismiss } from "~/lib/dismiss";

interface AnchoredPopoverProps {
  /** What a screen reader calls it. */
  label: string;
  x: number;
  y: number;
  width: number;
  onClose: () => void;
  /** The button that opens it, whose own click must not close it first. */
  ignoreSelector?: string;
  children: JSX.Element;
}

/**
 * A small panel at a point of the window. It is mounted outside the card or row
 * it belongs to, which would cut it off. Escape, a click elsewhere and scrolling
 * close it.
 */
export const AnchoredPopover: ParentComponent<AnchoredPopoverProps> = (props) => {
  const [pos, setPos] = createSignal({ x: props.x, y: props.y });
  const opener = document.activeElement;
  let rootRef: HTMLDivElement | undefined;

  installDismiss(() => rootRef, () => true, () => props.onClose(), {
    ignoreSelector: props.ignoreSelector,
  });

  onMount(() => {
    const el = rootRef!;
    const keepInWindow = () => {
      const pad = 8;
      const { width, height } = el.getBoundingClientRect();
      setPos({
        x: Math.max(pad, Math.min(props.x, window.innerWidth - width - pad)),
        y: Math.max(pad, Math.min(props.y, window.innerHeight - height - pad)),
      });
    };
    keepInWindow();
    const resized =
      typeof ResizeObserver === "function" ? new ResizeObserver(keepInWindow) : null;
    resized?.observe(el);
    (el.querySelector<HTMLElement>("[autofocus]") ?? el.querySelector("input"))?.focus();

    const onScroll = () => props.onClose();
    window.addEventListener("scroll", onScroll, true);
    onCleanup(() => {
      resized?.disconnect();
      window.removeEventListener("scroll", onScroll, true);
      const active = document.activeElement;
      const focusIsLoose = !active || active === document.body || el.contains(active);
      if (focusIsLoose && opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    });
  });

  return (
    <Portal>
      <div
        ref={rootRef}
        role="dialog"
        aria-label={props.label}
        class="glass fixed z-50 flex flex-col gap-2 rounded-lg"
        style={{
          left: `${pos().x}px`,
          top: `${pos().y}px`,
          width: `${props.width}px`,
          padding: "var(--ui-pad-section)",
          background: "var(--color-popover-bg)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {props.children}
      </div>
    </Portal>
  );
};
