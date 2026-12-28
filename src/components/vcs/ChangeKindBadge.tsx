import type { Component } from "solid-js";
import type * as ipc from "~/ipc";

const KIND_LABEL: Record<ipc.GitChangeKind, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  typechange: "T",
  none: "",
};

const KIND_COLOR: Record<ipc.GitChangeKind, string> = {
  added: "var(--color-ok)",
  modified: "var(--color-warn)",
  deleted: "var(--color-err)",
  renamed: "var(--color-accent-2)",
  typechange: "var(--color-warn)",
  none: "var(--color-fg-3)",
};

/** What happened to the file, in a word. */
export const kindWord = (kind: ipc.GitChangeKind): string =>
  kind === "typechange" ? "type changed" : kind;

export const ChangeKindBadge: Component<{ kind: ipc.GitChangeKind; untracked?: boolean }> = (
  props,
) => (
  <span
    class="mono inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded text-[10px] font-semibold"
    style={{
      color: KIND_COLOR[props.kind],
      background: `color-mix(in srgb, ${KIND_COLOR[props.kind]} 13%, transparent)`,
    }}
    title={props.untracked ? "Untracked" : kindWord(props.kind)}
  >
    {props.untracked ? "U" : KIND_LABEL[props.kind]}
  </span>
);
