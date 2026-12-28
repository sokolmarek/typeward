import type { Component, JSX } from "solid-js";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { t } from "~/i18n";
import { DEFAULT_CENTER_SPLIT, centerSplit, editorLayout, setCenterSplit } from "~/stores/ui-store";
import { softKeyboardOpen } from "~/stores/viewport-store";
import { type Size, arrange, clampShare } from "./arrange";
import { DEFAULT_UPRIGHT_SHARE, setUprightShare, uprightShare } from "./state";

/** The page gets smaller a moment before Android says that a keyboard is there. */
const KEYBOARD_KNOWN_MS = 400;
const KEY_STEP = 0.02;

/**
 * Text and PDF, beside or above each other. Both stay mounted whatever is on
 * screen, so a turn of the tablet or a change of the view keeps the cursor, the
 * undo history and the place in the PDF. The text comes first in the document;
 * on an upright tablet only the picture is reversed.
 */
export const Split: Component<{ text: JSX.Element; pdf: JSX.Element }> = (props) => {
  let box!: HTMLDivElement;
  const [now, setNow] = createSignal<Size>({ width: 0, height: 0 }, {
    equals: (a, b) => a.width === b.width && a.height === b.height,
  });
  const [rest, setRest] = createSignal<Size>({ width: 1, height: 0 });

  onMount(() => {
    const read = () => {
      const { clientWidth: width, clientHeight: height } = box;
      // Behind another screen there is no size.
      if (width > 0 && height > 0) setNow({ width, height });
    };
    read();
    setRest(now());
    const observer = new ResizeObserver(read);
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on([now, softKeyboardOpen], ([size, keyboard]) => {
      clearTimeout(timer);
      if (keyboard && size.width === rest().width) return;
      // Another width is a turn or another window, never a keyboard. One that is
      // open takes from the height, which the screen then tells better.
      if (size.width !== rest().width) {
        const { width, height } = window.screen;
        setRest(keyboard && height > width ? { ...size, height: Math.max(size.height, size.width + 1) } : size);
      }
      else timer = setTimeout(() => setRest(size), KEYBOARD_KNOWN_MS);
    }),
  );
  onCleanup(() => clearTimeout(timer));

  const at = createMemo(() =>
    arrange(editorLayout(), now(), rest(), { beside: centerSplit(), below: uprightShare() }),
  );
  const both = () => at().text && at().pdf;
  const share = () => (at().sideBySide ? centerSplit() : uprightShare());
  const setShare = (value: number) =>
    (at().sideBySide ? setCenterSplit : setUprightShare)(clampShare(value));

  let held = false;
  const onPointerDown = (e: PointerEvent & { currentTarget: HTMLElement }) => {
    held = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!held) return;
    const r = box.getBoundingClientRect();
    setShare(
      at().sideBySide ? (e.clientX - r.left) / r.width : (r.bottom - e.clientY) / rest().height,
    );
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const [more, less] = at().sideBySide ? ["ArrowRight", "ArrowLeft"] : ["ArrowUp", "ArrowDown"];
    if (e.key !== more && e.key !== less) return;
    e.preventDefault();
    setShare(share() + (e.key === more ? KEY_STEP : -KEY_STEP));
  };

  const pane = (shown: boolean, size: number | null): JSX.CSSProperties => ({
    display: shown ? undefined : "none",
    flex: size === null ? "1 1 0" : `0 0 ${size}px`,
  });

  return (
    <div
      ref={box}
      class="flex h-full w-full overflow-hidden"
      style={{ "flex-direction": at().sideBySide ? "row" : "column-reverse" }}
    >
      <div
        class="min-h-0 min-w-0 overflow-hidden"
        style={pane(at().text, both() ? at().textSize : null)}
        data-pane-hidden={at().text ? undefined : ""}
      >
        {props.text}
      </div>
      <div
        role="separator"
        tabindex={0}
        aria-label={t("Resize text and PDF")}
        aria-orientation={at().sideBySide ? "vertical" : "horizontal"}
        aria-valuemin={25}
        aria-valuemax={75}
        aria-valuenow={Math.round(share() * 100)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => (held = false)}
        onPointerCancel={() => (held = false)}
        onDblClick={() =>
          setShare(at().sideBySide ? DEFAULT_CENTER_SPLIT : DEFAULT_UPRIGHT_SHARE)
        }
        onKeyDown={onKeyDown}
        class={`relative z-10 flex-shrink-0 touch-none bg-[var(--color-glass-stroke)] ${
          at().sideBySide ? "w-px cursor-col-resize" : "h-px cursor-row-resize"
        }`}
        style={{ display: both() ? undefined : "none" }}
      >
        {/* Wider than the line, so that a finger finds it. */}
        <span class={`absolute ${at().sideBySide ? "inset-y-0 -inset-x-3" : "inset-x-0 -inset-y-3"}`} />
        <span
          class={`absolute rounded-full bg-[var(--color-fg-3)] ring-2 ring-[var(--color-bg-base)] ${
            at().sideBySide
              ? "left-1/2 top-1/2 h-13 w-[5px] -translate-x-1/2 -translate-y-1/2"
              : "left-1/2 top-1/2 h-[5px] w-13 -translate-x-1/2 -translate-y-1/2"
          }`}
        />
      </div>
      <div
        class="min-h-0 min-w-0 overflow-hidden"
        style={pane(at().pdf, null)}
        data-pane-hidden={at().pdf ? undefined : ""}
      >
        {props.pdf}
      </div>
    </div>
  );
};
