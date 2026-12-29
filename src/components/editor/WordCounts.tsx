import { createEffect, createSignal, on, onCleanup, type Component } from "solid-js";
import { t } from "~/i18n";
import { number } from "~/i18n/format";
import { readProjectTextFile } from "~/ipc";
import { whenIdle } from "~/lib/idle";
import { recordError } from "~/lib/telemetry";
import { countWords, ProjectWords, textKindOf } from "~/lib/word-count";
import { activeFile, openFiles, project } from "~/stores/editor-store";
import { getActiveEditorView, selectedRanges } from "~/stores/editor-view-store";
import { fsVersion } from "~/stores/watcher-store";

/** Long enough that nothing is counted while someone types. */
const TYPING_PAUSE_MS = 300;
const SWITCH_PAUSE_MS = 50;

/**
 * Words in the open file, or in what is selected there, and in the whole
 * project from its main file on. A long file takes some milliseconds to count,
 * so it waits for a pause.
 */
export const WordCounts: Component = () => {
  const [inFile, setInFile] = createSignal<number | null>(null);
  const [inSelection, setInSelection] = createSignal<number | null>(null);
  const [inProject, setInProject] = createSignal<number | null>(null);

  let counter: ProjectWords | undefined;
  let countedRoot: string | undefined;
  let run = 0;
  const count = async (): Promise<void> => {
    const mine = ++run;
    const current = project();
    const file = activeFile();
    if (!current) return;
    if (countedRoot !== current.rootPath) {
      countedRoot = current.rootPath;
      counter = new ProjectWords((relPath) =>
        readProjectTextFile(current.rootPath, relPath).catch(() => null),
      );
      setInProject(null);
    }
    const words = counter!;
    setInFile(file ? (words.file(file.relPath, file.content)?.words ?? null) : null);
    const total = await words.total(
      current.rootFile,
      (relPath) => openFiles().find((f) => f.relPath === relPath)?.content,
    );
    if (mine === run) setInProject(total);
  };
  const countNow = () =>
    void count().catch((e: unknown) => recordError("word-count", "counting words failed", e));

  let countTimer: ReturnType<typeof setTimeout> | undefined;
  let countedPath: string | undefined;
  createEffect(() => {
    const path = activeFile()?.path;
    openFiles();
    project();
    clearTimeout(countTimer);
    countTimer = setTimeout(
      () => whenIdle(countNow),
      path === countedPath ? TYPING_PAUSE_MS : SWITCH_PAUSE_MS,
    );
    countedPath = path;
  });
  createEffect(
    on(
      fsVersion,
      () => {
        counter?.filesChanged();
        clearTimeout(countTimer);
        countTimer = setTimeout(() => whenIdle(countNow), TYPING_PAUSE_MS);
      },
      { defer: true },
    ),
  );

  let selectionTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const ranges = selectedRanges();
    const kind = textKindOf(activeFile()?.relPath ?? "");
    clearTimeout(selectionTimer);
    if (ranges.length === 0 || !kind) {
      setInSelection(null);
      return;
    }
    selectionTimer = setTimeout(() => {
      const text = getActiveEditorView()?.state.doc.toString();
      if (text !== undefined) setInSelection(countWords(text, kind, ranges).words);
    }, 150);
  });

  onCleanup(() => {
    run++;
    clearTimeout(countTimer);
    clearTimeout(selectionTimer);
  });

  return (
    <div class="grid grid-cols-2 gap-2">
      <Stat
        label={inSelection() === null ? t("Words in file") : t("Words selected")}
        value={inSelection() ?? inFile()}
        title={t("Text, headings and captions, without commands, math, tables and comments")}
      />
      <Stat
        label={t("In project")}
        value={inProject()}
        title={t("Words in the main file and the files that it includes")}
      />
    </div>
  );
};

const Stat: Component<{ label: string; value: number | null; title: string }> = (props) => (
  <div class="glass-soft rounded-lg px-2 py-1.5" title={props.title}>
    <div class="label-xs truncate text-fg-3">{props.label}</div>
    <div class="mono mt-0.5 text-base font-semibold text-fg-1">
      {props.value === null ? "–" : number(props.value)}
    </div>
  </div>
);
