import type { Component } from "solid-js";
import { type Msg, msg, t, tr } from "~/i18n";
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

const KIND_WORD: Record<ipc.GitChangeKind, Msg> = {
  added: msg("added##a file in git"),
  modified: msg("modified##a file in git"),
  deleted: msg("deleted##a file in git"),
  renamed: msg("renamed##a file in git"),
  typechange: msg("type changed##a file in git"),
  none: msg("none##a file in git that did not change"),
};

/** What happened to the file, in a word. */
export const kindWord = (kind: ipc.GitChangeKind): string => tr(KIND_WORD[kind]);

export const ChangeKindBadge: Component<{ kind: ipc.GitChangeKind; untracked?: boolean }> = (
  props,
) => (
  <span
    class="mono inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded text-[10px] font-semibold"
    style={{
      color: KIND_COLOR[props.kind],
      background: `color-mix(in srgb, ${KIND_COLOR[props.kind]} 13%, transparent)`,
    }}
    title={props.untracked ? t("Untracked##a file in git") : kindWord(props.kind)}
  >
    {props.untracked ? "U" : KIND_LABEL[props.kind]}
  </span>
);
