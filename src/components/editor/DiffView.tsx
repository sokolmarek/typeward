import type { Component } from "solid-js";
import { Show, createEffect, createSignal, onCleanup } from "solid-js";
import { t } from "~/i18n";
import { toLF } from "~/lib/reviews/lines";
import { recordError } from "~/lib/telemetry";
import { mountHistoryDiff } from "./history-diff";

/** The same words, whatever the line endings are. */
export const isSameText = (a: string, b: string): boolean => a === b || toLF(a) === toLF(b);

/**
 * Two versions of a text in one read-only view, with what each side has alone
 * marked. Version history, uncommitted changes and past commits all use it.
 */
export const DiffView: Component<{
  before: string;
  after: string;
  /** What the marked text is to the reader, for example "Removed". */
  removedLabel: string;
  addedLabel: string;
}> = (props) => {
  const [showAll, setShowAll] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const same = () => isSameText(props.before, props.after);

  return (
    <Show
      when={!same()}
      fallback={
        <div class="glass-inset rounded-md px-3 py-6 text-center text-sm text-fg-2">
          {props.before === props.after
            ? t("Both have the same text.")
            : t("Both have the same text. Only the line endings differ.")}
        </div>
      }
    >
      <div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-2">
        <Show when={props.before !== ""}>
          <Legend sign={"\u2212"} color="var(--color-err)" label={props.removedLabel} />
        </Show>
        <Show when={props.after !== ""}>
          <Legend sign="+" color="var(--color-ok)" label={props.addedLabel} />
        </Show>
        {/* With one side empty every line is marked, and none is folded away. */}
        <Show when={props.before !== "" && props.after !== ""}>
          <label class="ml-auto flex items-center gap-1.5 select-none">
            <input
              type="checkbox"
              checked={showAll()}
              onChange={(e) => setShowAll(e.currentTarget.checked)}
              class="h-3 w-3 rounded accent-[var(--color-accent-1)]"
            />
            {t("Show the whole file")}
          </label>
        </Show>
      </div>
      <Show when={failed()}>
        <div role="alert" class="mb-2 text-xs text-[var(--color-err)]">
          {t("The comparison could not be shown. Close this window and try again.")}
        </div>
      </Show>
      <DiffHost
        before={props.before}
        after={props.after}
        hideUnchanged={!showAll()}
        onFail={() => setFailed(true)}
      />
    </Show>
  );
};

const Legend: Component<{ sign: string; color: string; label: string }> = (props) => (
  <span class="flex items-center gap-1.5">
    <span
      aria-hidden="true"
      class="mono inline-flex h-4 w-4 items-center justify-center rounded font-semibold"
      style={{
        color: props.color,
        background: `color-mix(in srgb, ${props.color} 16%, transparent)`,
      }}
    >
      {props.sign}
    </span>
    {props.label}
  </span>
);

/** The merge package loads on demand, so the view arrives a moment later. */
const DiffHost: Component<{
  before: string;
  after: string;
  hideUnchanged: boolean;
  onFail: () => void;
}> = (props) => {
  let el!: HTMLDivElement;
  let destroy: (() => void) | null = null;
  let generation = 0;

  const clear = () => {
    generation++;
    destroy?.();
    destroy = null;
  };

  createEffect(() => {
    const { before, after, hideUnchanged } = props;
    clear();
    const current = generation;
    // CodeMirror reads every line ending as one break. Compared as they are,
    // each line of a file with CRLF would count as changed.
    void mountHistoryDiff(el, toLF(before), toLF(after), { hideUnchanged })
      .then((teardown) => {
        // A newer mount (or unmount) superseded this one while the chunk loaded.
        if (current !== generation) teardown();
        else destroy = teardown;
      })
      .catch((e) => {
        recordError("diff", "mounting the diff failed", e);
        if (current === generation) props.onFail();
      });
  });
  onCleanup(clear);

  return (
    <div
      ref={el}
      role="region"
      aria-label={t("Comparison")}
      // Scrolls, so the keyboard has to reach it.
      tabindex="0"
      class="glass-inset overflow-auto scroll rounded-md outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent-1)]"
      style={{ "max-height": "52vh", "min-height": "120px" }}
    />
  );
};
