import { ChevronDown, ChevronUp } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createEffect, createResource, createSignal, createUniqueId, on } from "solid-js";

import { ChangeKindBadge, kindWord } from "./ChangeKindBadge";
import { Button } from "~/components/primitives/Button";
import { t, tn } from "~/i18n";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { absoluteStamp, relativeTime } from "~/lib/time";

const PAGE = 50;

export type OpenCommitFile = (
  commit: ipc.GitCommit,
  detail: ipc.GitCommitDetail,
  file: ipc.GitCommitFile,
) => void;

/** The commits of the current branch, newest first. One opens to its files. */
export const CommitHistory: Component<{
  root: string;
  head: string | null;
  onOpenFile: OpenCommitFile;
}> = (props) => {
  const [commits, setCommits] = createSignal<ipc.GitCommit[]>([]);
  const [hasMore, setHasMore] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [expanded, setExpanded] = createSignal<string | null>(null);
  let generation = 0;
  /** What the last page was added to, so that a failed one is asked for again. */
  let base: ipc.GitCommit[] = [];

  const load = async (from: ipc.GitCommit[]) => {
    const { root, head } = props;
    if (!head) return;
    const current = ++generation;
    base = from;
    setLoading(true);
    setError(null);
    try {
      const page = await ipc.gitLog(root, { start: head, skip: from.length, limit: PAGE });
      if (current !== generation) return;
      // The rows of commits that were there before stay, with the focus in them.
      const known = new Map(commits().map((c) => [c.oid, c]));
      setCommits([...from, ...page.map((c) => known.get(c.oid) ?? c)]);
      setHasMore(page.length === PAGE);
    } catch (e) {
      if (current === generation) setError(describeIpcError(e));
    } finally {
      if (current === generation) setLoading(false);
    }
  };

  // The list stays up until the new one is there, so a commit does not make it
  // flash.
  createEffect(on(() => [props.root, props.head], () => inBackground(load([]))));

  return (
    <Show
      when={props.head}
      fallback={<div class="px-4 py-6 text-center text-sm text-fg-3">{t("No commits yet.")}</div>}
    >
      <ul aria-label={t("Commits")}>
        <For each={commits()}>
          {(commit) => (
            <CommitRow
              root={props.root}
              commit={commit}
              expanded={expanded() === commit.oid}
              onToggle={() =>
                setExpanded((open) => (open === commit.oid ? null : commit.oid))
              }
              onOpenFile={props.onOpenFile}
            />
          )}
        </For>
      </ul>
      <Show when={error()}>
        <div role="alert" class="select-text px-3 py-2 text-xs text-[var(--color-err)]">
          {error()}
        </div>
      </Show>
      <Show when={loading() && commits().length === 0}>
        <div class="px-4 py-6 text-center text-sm text-fg-3">{t("Loading commits…")}</div>
      </Show>
      <Show when={hasMore() || error()}>
        <div class="px-3 py-2 text-center">
          <Button
            size="sm"
            loading={loading()}
            onClick={() => inBackground(load(error() ? base : commits()))}
          >
            {error() ? t("Try again") : t("Show older commits")}
          </Button>
        </div>
      </Show>
    </Show>
  );
};

const CommitRow: Component<{
  root: string;
  commit: ipc.GitCommit;
  expanded: boolean;
  onToggle: () => void;
  onOpenFile: OpenCommitFile;
}> = (props) => {
  const detailId = createUniqueId();
  const at = () => props.commit.timestamp * 1000;
  return (
    <li class="border-b border-glass-stroke/40">
      <button
        type="button"
        aria-expanded={props.expanded}
        aria-controls={props.expanded ? detailId : undefined}
        onClick={() => props.onToggle()}
        class="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-[var(--color-control-fill)]"
      >
        <span class="min-w-0 flex-1">
          <span
            class="block text-sm text-fg-1"
            classList={{ truncate: !props.expanded, "break-words": props.expanded }}
          >
            {props.commit.message || t("(no message)")}
          </span>
          <span class="mt-0.5 flex min-w-0 gap-1 text-xs text-fg-3">
            <span class="truncate">{props.commit.authorName}</span>
            <span class="flex-shrink-0" title={absoluteStamp(at())}>
              · {relativeTime(at())}
            </span>
          </span>
        </span>
        <span class="mt-0.5 flex-shrink-0 text-fg-3">
          <Show when={props.expanded} fallback={<ChevronDown size={12} />}>
            <ChevronUp size={12} />
          </Show>
        </span>
      </button>
      <Show when={props.expanded}>
        <div id={detailId} class="px-3 pb-2.5 pt-1.5">
          <CommitDetails {...props} />
        </div>
      </Show>
    </li>
  );
};

const CommitDetails: Component<{
  root: string;
  commit: ipc.GitCommit;
  onOpenFile: OpenCommitFile;
}> = (props) => {
  const [detail] = createResource(() => ipc.gitCommitDetail(props.root, props.commit.oid));
  /** What the message says after its first line, which the row shows. */
  const body = (message: string) => message.split("\n").slice(1).join("\n").trim();
  return (
    <>
      <div class="select-text text-xs text-fg-3">
        {absoluteStamp(props.commit.timestamp * 1000)} ·{" "}
        <span class="mono" title={props.commit.oid}>
          {props.commit.shortOid}
        </span>
        <Show when={props.commit.authorEmail}> · {props.commit.authorEmail}</Show>
      </div>
      <Show when={detail.error}>
        <div role="alert" class="mt-1.5 select-text text-xs text-[var(--color-err)]">
          {describeIpcError(detail.error)}
        </div>
      </Show>
      <Show when={detail.loading}>
        <div class="mt-1.5 text-xs text-fg-3">{t("Loading files…")}</div>
      </Show>
      <Show when={!detail.loading && !detail.error && detail()}>
        {(d) => (
          <>
            <Show when={body(d().message)}>
              {(text) => (
                <div class="mt-1.5 select-text whitespace-pre-wrap break-words text-sm text-fg-2">
                  {text()}
                </div>
              )}
            </Show>
            <Show
              when={d().files.length > 0}
              fallback={<div class="mt-1.5 text-xs text-fg-3">{t("No files changed.")}</div>}
            >
              <ul class="mt-1.5" aria-label={t("Files in this commit")}>
                <For each={d().files}>
                  {(file) => (
                    <li>
                      <button
                        type="button"
                        onClick={() => props.onOpenFile(props.commit, d(), file)}
                        aria-label={`${file.path}, ${kindWord(file.kind)}`}
                        title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                        class="-mx-1 flex w-[calc(100%+0.5rem)] items-center gap-2 rounded px-1 py-1 text-left hover:bg-[var(--color-control-fill)]"
                      >
                        <ChangeKindBadge kind={file.kind} />
                        <span class="mono truncate text-sm text-fg-1">{file.path}</span>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <Show when={d().more > 0}>
              <div class="mt-1 text-xs text-fg-3">
                {tn(d().more, "{n} more file is not listed.", "{n} more files are not listed.")}
              </div>
            </Show>
          </>
        )}
      </Show>
    </>
  );
};
