import { RadioGroup } from "@kobalte/core/radio-group";
import { Copy, Pencil, Trash2 } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Show, createMemo, createSignal } from "solid-js";
import { TextField } from "~/components/forms/TextField";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { IconButton } from "~/components/primitives/IconButton";
import { type Msg, msg, rich, t, tr } from "~/i18n";
import type { Snippet, SnippetFormat } from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { folded } from "~/lib/fuzzy";
import { inBackground } from "~/lib/in-background";
import { BUILTIN_SNIPPETS, snippetName } from "~/lib/snippets/builtin";
import { notifyError, notifySuccess } from "~/lib/toast";
import {
  changeSnippets,
  exportSnippets,
  importSnippets,
  snippetProblems,
  snippetsLoaded,
  userSnippets,
} from "~/stores/snippet-store";
import { assignShortcut, shortcutOverrides } from "~/stores/shortcut-store";
import { Card } from "./panel-parts";

const FORMATS: SnippetFormat[] = ["latex", "typst", "markdown", "any"];
const FORMAT_NAMES = { latex: "LaTeX", typst: "Typst", markdown: "Markdown" };
const formatLabel = (format: SnippetFormat): string =>
  format === "any" ? t("All files") : FORMAT_NAMES[format];

const matches = (snippet: Snippet, query: string): boolean => {
  const { name, trigger, body, format } = snippet;
  const q = folded(query.trim());
  return [name, snippetName(snippet), trigger, body, formatLabel(format)].some((text) =>
    folded(text).includes(q),
  );
};

const EMPTY: Snippet = { id: "", name: "", trigger: "", body: "", format: "latex" };

async function removeSnippet(snippet: Snippet): Promise<void> {
  const at = userSnippets().findIndex((s) => s.id === snippet.id);
  try {
    await changeSnippets((all) => all.filter((s) => s.id !== snippet.id));
  } catch (e) {
    notifyError(t("Couldn't delete {snippet}", { snippet: snippet.name }), describeIpcError(e));
    return;
  }
  const command = `snippet.${snippet.id}`;
  const shortcut = shortcutOverrides()[command];
  if (shortcut) assignShortcut({ id: command }, "");
  notifySuccess(t("Deleted {snippet}", { snippet: snippet.name }), undefined, {
    label: t("Undo"),
    run: () => {
      changeSnippets((all) => [...all.slice(0, at), snippet, ...all.slice(at)])
        .then(() => {
          if (shortcut) assignShortcut({ id: command }, shortcut);
        })
        .catch((e) =>
          notifyError(
            t("Couldn't restore {snippet}", { snippet: snippet.name }),
            describeIpcError(e),
          ),
        );
    },
  });
}

export const SnippetsPanel: Component = () => {
  const [filter, setFilter] = createSignal("");
  const [editing, setEditing] = createSignal<Snippet | null>(null);
  const own = createMemo(() => userSnippets().filter((s) => matches(s, filter())));
  const builtin = createMemo(() => BUILTIN_SNIPPETS.filter((s) => matches(s, filter())));

  return (
    <div class="space-y-3">
      <Card
        setting="own-snippets"
        subtitle={t("Text you use often. Type its trigger and press Tab, or pick it in the command palette. Give one a shortcut under Keyboard.")}
        action={
          <div class="flex flex-shrink-0 gap-2">
            <Button variant="secondary" size="sm" onClick={() => inBackground(importSnippets())}>
              {t("Import")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={userSnippets().length === 0}
              onClick={() => inBackground(exportSnippets())}
            >
              {t("Export")}
            </Button>
            <Button variant="primary" size="sm" onClick={() => setEditing(EMPTY)}>
              {t("New snippet")}
            </Button>
          </div>
        }
      >
        <Show when={snippetProblems().length > 0}>
          <div class="select-text space-y-1 border-b border-glass-stroke px-5 py-3 text-sm text-fg-2">
            <p class="font-medium text-[var(--color-err)]">
              {snippetsLoaded()
                ? t("Some of your snippets could not be read")
                : t("Your snippets could not be read")}
            </p>
            <For each={snippetProblems()}>{(problem) => <p>{describeIpcError(problem)}</p>}</For>
            <p>
              {snippetsLoaded()
                ? t("The file as it was is kept as snippets.json.corrupt in the app data folder.")
                : t("The file snippets.json in the app data folder was not changed. You can save snippets again once it can be read.")}
            </p>
          </div>
        </Show>
        <div class="border-b border-glass-stroke px-5 py-3.5">
          <TextField
            label={t("Filter snippets")}
            hideLabel
            size="sm"
            type="search"
            placeholder={t("Filter by name, trigger, or text")}
            value={filter()}
            onInput={(e) => setFilter(e.currentTarget.value)}
          />
        </div>
        <For
          each={own()}
          fallback={
            <p class="px-5 py-6 text-center text-sm text-fg-3">
              {filter()
                ? t("None of yours matches the filter.")
                : t("None yet. Start with a new one, or copy one from below.")}
            </p>
          }
        >
          {(snippet) => (
            <SnippetRow snippet={snippet}>
              <IconButton
                label={t("Edit {snippet}", { snippet: snippet.name })}
                touchTarget
                onClick={() => setEditing(snippet)}
              >
                <Pencil size={13} />
              </IconButton>
              <IconButton
                label={t("Delete {snippet}", { snippet: snippet.name })}
                touchTarget
                onClick={() => inBackground(removeSnippet(snippet))}
              >
                <Trash2 size={13} />
              </IconButton>
            </SnippetRow>
          )}
        </For>
      </Card>
      <Card
        setting="builtin-snippets"
        subtitle={t("Copy one to change it. With the same trigger, yours is used instead.")}
      >
        <For
          each={builtin()}
          fallback={
            <p class="px-5 py-6 text-center text-sm text-fg-3">
              {t("No built-in snippet matches the filter.")}
            </p>
          }
        >
          {(snippet) => (
            <SnippetRow snippet={snippet}>
              <IconButton
                label={t("Copy {snippet} for {format}", {
                  snippet: snippetName(snippet),
                  format: formatLabel(snippet.format),
                })}
                touchTarget
                onClick={() => {
                  const { trigger, body, format } = snippet;
                  setEditing({ id: "", name: snippetName(snippet), trigger, body, format });
                }}
              >
                <Copy size={13} />
              </IconButton>
            </SnippetRow>
          )}
        </For>
      </Card>
      <Show when={editing()} keyed>
        {(snippet) => <SnippetDialog snippet={snippet} onClose={() => setEditing(null)} />}
      </Show>
    </div>
  );
};

const SnippetRow: Component<{ snippet: Snippet; children: JSX.Element }> = (props) => (
  <div class="flex items-center gap-4 border-t border-glass-stroke px-5 py-3 first:border-t-0">
    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-2 text-base font-medium text-fg-1">
        <span class="truncate">{snippetName(props.snippet)}</span>
        <Show when={props.snippet.trigger}>
          <span
            class="mono flex-shrink-0 rounded border border-[var(--color-control-stroke)] bg-[var(--color-control-fill)] px-1.5 text-xs font-normal text-fg-2"
            title={t("Trigger")}
          >
            {props.snippet.trigger}
          </span>
        </Show>
      </div>
      <div class="mono mt-0.5 truncate text-xs text-fg-3">
        {props.snippet.body.trim().replace(/\s*\n\s*/g, " ")}
      </div>
    </div>
    <span class="flex-shrink-0 text-xs text-fg-3">{formatLabel(props.snippet.format)}</span>
    <div class="flex flex-shrink-0 items-center gap-1">{props.children}</div>
  </div>
);

/** What can be put into the text besides text, by what it does. */
const MARKS: { label: Msg; mark: (nextNumber: number) => string }[] = [
  { label: msg("Place to fill in"), mark: (n) => `\${${n}:text}` },
  { label: msg("Selected text"), mark: () => "${selection}" },
  { label: msg("Where the cursor ends"), mark: () => "${0}" },
];

const SnippetDialog: Component<{ snippet: Snippet; onClose: () => void }> = (props) => {
  const [name, setName] = createSignal(props.snippet.name);
  const [trigger, setTrigger] = createSignal(props.snippet.trigger);
  const [body, setBody] = createSignal(props.snippet.body);
  const [format, setFormat] = createSignal(props.snippet.format);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let textarea: HTMLTextAreaElement | undefined;

  const triggerError = () => (/\s/.test(trigger()) ? t("A trigger has no spaces.") : undefined);
  const alsoTriggeredBy = () =>
    trigger() === ""
      ? undefined
      : userSnippets().find(
          (s) =>
            s.id !== props.snippet.id &&
            s.trigger === trigger() &&
            (s.format === format() || s.format === "any" || format() === "any"),
        );
  const canSave = () => name().trim() !== "" && body().trim() !== "" && !triggerError();

  const insertMark = (mark: (nextNumber: number) => string) => {
    if (!textarea) return;
    const numbers = [...body().matchAll(/\$\{(\d{1,2})/g)].map((m) => +m[1]);
    textarea.focus();
    textarea.setRangeText(
      mark(Math.max(0, ...numbers) + 1),
      textarea.selectionStart,
      textarea.selectionEnd,
      "end",
    );
    setBody(textarea.value);
  };

  const save = async () => {
    if (!canSave() || saving()) return;
    setSaving(true);
    setError(null);
    const id = props.snippet.id || crypto.randomUUID();
    const snippet = { id, name: name(), trigger: trigger(), body: body(), format: format() };
    try {
      await changeSnippets((all) =>
        all.some((s) => s.id === id)
          ? all.map((s) => (s.id === id ? snippet : s))
          : [...all, snippet],
      );
      props.onClose();
    } catch (e) {
      setError(describeIpcError(e));
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={props.snippet.id ? t("Edit snippet") : t("New snippet")}
      widthClass="w-[560px]"
      footer={
        <>
          <Button variant="secondary" size="compact" onClick={() => props.onClose()}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            size="compact"
            disabled={!canSave()}
            loading={saving()}
            onClick={() => inBackground(save())}
          >
            {t("Save")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-4">
        <div class="grid grid-cols-[1fr_10rem] gap-3">
          <TextField
            label={t("Name##of a snippet")}
            maxLength={80}
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
          />
          <TextField
            label={t("Trigger (optional)")}
            mono
            maxLength={32}
            autocapitalize="off"
            autocomplete="off"
            spellcheck={false}
            value={trigger()}
            onInput={(e) => setTrigger(e.currentTarget.value)}
            error={triggerError()}
          />
        </div>
        <Show when={alsoTriggeredBy()}>
          {(other) => (
            <p class="text-xs text-fg-2">
              {t("{snippet} has this trigger too. The list shows both, and Tab takes the first.", {
                snippet: other().name,
              })}
            </p>
          )}
        </Show>
        <RadioGroup
          value={format()}
          orientation="horizontal"
          onChange={(value) => setFormat(value as SnippetFormat)}
          class="flex flex-col gap-1"
        >
          <RadioGroup.Label class="text-sm font-medium text-fg-2">
            {t("Use in")}
          </RadioGroup.Label>
          <div class="flex gap-1 self-start rounded-md bg-[var(--color-control-fill)] p-0.5">
            <For each={FORMATS}>
              {(option) => (
                <RadioGroup.Item value={option} class="relative">
                  <RadioGroup.ItemInput class="peer sr-only" />
                  <RadioGroup.ItemLabel class="flex h-7 pointer-coarse:min-h-11 cursor-pointer items-center rounded border border-transparent px-2.5 text-sm text-fg-2 hover:text-fg-1 data-[checked]:border-[var(--color-control-stroke)] data-[checked]:bg-[var(--color-control-fill-hover)] data-[checked]:font-medium data-[checked]:text-fg-1 peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--color-focus-ring)]">
                    {formatLabel(option)}
                  </RadioGroup.ItemLabel>
                </RadioGroup.Item>
              )}
            </For>
          </div>
        </RadioGroup>
        <div class="flex flex-col gap-1.5">
          <label class="text-sm font-medium text-fg-2" for="snippet-text">
            {t("Text")}
          </label>
          <textarea
            id="snippet-text"
            ref={textarea}
            rows={8}
            maxLength={10_000}
            spellcheck={false}
            autocapitalize="off"
            aria-describedby="snippet-text-help"
            value={body()}
            onInput={(e) => setBody(e.currentTarget.value)}
            class="glass-inset mono w-full resize-y rounded-md px-3 py-2 text-sm leading-relaxed text-fg-1 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-focus-ring)]"
          />
          <div class="flex flex-wrap gap-1.5" role="group" aria-label={t("Insert into the text")}>
            <For each={MARKS}>
              {(m) => (
                <Button variant="secondary" size="sm" onClick={() => insertMark(m.mark)}>
                  {tr(m.label)}
                </Button>
              )}
            </For>
          </div>
          <p id="snippet-text-help" class="text-xs leading-relaxed text-fg-3">
            {rich(
              "Tab goes through the places to fill in by their number, as in <a>{place}</a>. The same number twice is filled in once. With <a>{selection}</a>, the snippet goes around what you selected.",
              { a: (text) => <code class="mono text-fg-2">{text}</code> },
              { place: "${1:text}", selection: "${selection}" },
            )}
          </p>
        </div>
        <Show when={error()}>
          <p role="alert" class="select-text text-sm text-[var(--color-err)]">
            {error()}
          </p>
        </Show>
      </div>
    </Dialog>
  );
};
