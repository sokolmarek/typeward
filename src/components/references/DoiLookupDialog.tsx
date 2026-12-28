import { type Msg, msg, rich, t, tr } from "~/i18n";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";
import { Plus } from "lucide-solid";
import type { Component } from "solid-js";
import { createSignal, For, Show } from "solid-js";

import { citationSnippet } from "~/adapters/format-tables";
import type { ProjectFormat } from "~/adapters/types";
import { requestDoiLookup_, setRequestDoiLookup } from "~/commands/palette-store";
import { TextField } from "~/components/forms/TextField";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import {
  LIBRARY_REL_PATH,
  refreshLibraryBib,
  refreshProblem,
} from "~/integrations/references/aggregator";
import {
  appendLocalAddition,
  classifyLookupInput,
  lookupCitation,
} from "~/integrations/references/doi-lookup";
import { activeFile, project } from "~/stores/editor-store";
import { insertAtCursor } from "~/stores/editor-view-store";

/** How a document loads the library. Without it the new citation stays undefined. */
const LOAD_LIBRARY: Record<ProjectFormat, { code: string; use?: Msg }[]> = {
  latex: [
    { code: `\\addbibresource{${LIBRARY_REL_PATH}}`, use: msg("with biblatex") },
    { code: `\\bibliography{${LIBRARY_REL_PATH.replace(/\.bib$/, "")}}`, use: msg("with BibTeX") },
  ],
  typst: [{ code: `#bibliography("${LIBRARY_REL_PATH}")` }],
};

const mono = (text: string) => <span class="mono">{text}</span>;

/** Rendered once at the App root and opened through `setRequestDoiLookup`. */
export const DoiLookupDialog: Component = () => {
  const [input, setInput] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [added, setAdded] = createSignal<{ key: string; isNew: boolean } | null>(null);
  const [problem, setProblem] = createSignal<{ title: string; detail: string } | null>(null);

  // A lookup can outlast the dialog it was started in. What it finds then is no
  // news for the lookup that has the dialog now.
  let opening = 0;

  const reset = () => {
    opening++;
    setInput("");
    setBusy(false);
    setError(null);
    setAdded(null);
    setProblem(null);
  };

  const close = () => {
    setRequestDoiLookup(false);
    reset();
  };

  const handleInsert = () => {
    const proj = project();
    const entry = added();
    if (proj && entry && insertAtCursor(citationSnippet(proj.format, entry.key))) close();
  };

  const handleAdd = async () => {
    setError(null);
    setAdded(null);
    setProblem(null);
    const proj = project();
    if (!proj) {
      setError(t("Open a project first."));
      return;
    }
    const classified = classifyLookupInput(input());
    if (classified.kind === "unknown") {
      setError(
        t("This is not a DOI or an arXiv ID. Examples: 10.1145/3290605.3300479 or 2403.04132."),
      );
      return;
    }

    setBusy(true);
    const mine = opening;
    try {
      const result = await lookupCitation(input());
      const entry = await appendLocalAddition(proj, result.bibtex);
      const problem = refreshProblem(await refreshLibraryBib(proj));
      if (mine !== opening) {
        const title = entry.added
          ? t("Added {key}", { key: entry.key })
          : t("{key} is already in the library", { key: entry.key });
        if (problem) notifyInfo(title, `${problem.title}. ${problem.detail}`);
        else notifySuccess(title);
        return;
      }
      setAdded({ key: entry.key, isNew: entry.added });
      setProblem(problem);
      setInput("");
    } catch (err) {
      if (mine === opening) setError(describeIpcError(err));
      else notifyError(t("Couldn't add the citation"), describeIpcError(err));
    } finally {
      if (mine === opening) setBusy(false);
    }
  };

  return (
    <Dialog
      open={requestDoiLookup_()}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("Add citation from DOI or arXiv")}
      description={t(
        "Paste a DOI, an arXiv ID, or a link to either. Typeward looks up the entry and adds it to the library of this project.",
      )}
      widthClass="w-[520px]"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {t("Close")}
          </Button>
          <Button
            variant="primary"
            leadingIcon={<Plus class="ui-icon-sm" />}
            loading={busy()}
            disabled={!input().trim()}
            onClick={() => inBackground(handleAdd())}
          >
            {busy() ? t("Fetching…##the entry of a DOI") : t("Add")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-3">
        <TextField
          label={t("DOI or arXiv ID")}
          hideLabel
          size="lg"
          type="text"
          value={input()}
          onInput={(e) => setInput(e.currentTarget.value)}
          placeholder={t("10.1145/3290605.3300479 or 2403.04132")}
          autofocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing && !busy()) inBackground(handleAdd());
          }}
        />

        <Show when={error()}>
          <div
            role="alert"
            class="select-text rounded-md border border-[var(--color-err)]/40 bg-[var(--color-err)]/10 px-3 py-2 text-sm text-[var(--color-err)]"
          >
            {error()}
          </div>
        </Show>
        <Show when={added()}>
          {(entry) => (
            <div
              role="status"
              class="flex select-text flex-col gap-2 rounded-md border border-[var(--color-ok)]/40 bg-[var(--color-ok)]/10 px-3 py-2 text-sm text-fg-1"
            >
              <div class="flex items-center gap-2">
                <span class="min-w-0 flex-1">
                  {entry().isNew
                    ? rich("Added <a>{key}</a>", { a: mono }, { key: entry().key })
                    : rich("Already in the library: <a>{key}</a>", { a: mono }, { key: entry().key })}
                </span>
                <Show when={activeFile()}>
                  <Button variant="secondary" size="sm" onClick={handleInsert}>
                    {t("Insert citation")}
                  </Button>
                </Show>
              </div>
              <Show when={project()}>
                {(proj) => (
                  <div class="text-fg-2">
                    {t("The document has to load the library once:")}
                    <For each={LOAD_LIBRARY[proj().format]}>
                      {(line) => (
                        <div>
                          <span class="mono break-all select-all">{line.code}</span>{" "}
                          {line.use && tr(line.use)}
                        </div>
                      )}
                    </For>
                  </div>
                )}
              </Show>
            </div>
          )}
        </Show>
        <Show when={problem()}>
          {(p) => (
            <div role="status" class="select-text text-sm text-fg-2">
              <span class="font-medium text-fg-1">{p().title}.</span> {p().detail}
            </div>
          )}
        </Show>
      </div>
    </Dialog>
  );
};
