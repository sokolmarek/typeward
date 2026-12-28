import { X } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Show, createMemo, createResource, createSignal, onMount } from "solid-js";
import { errorText, notifyError } from "~/components/feedback/Toaster";
import { Button } from "~/components/primitives/Button";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { isMobilePlatform } from "~/lib/platform";
import { notifySuccess } from "~/lib/toast";
import {
  describeDictionary,
  dictionaries,
  downloadDictionary,
  importDictionary,
  isDownloading,
  refreshDictionaries,
  removeDictionary,
} from "~/stores/dictionary-store";
import { integrationsSettings, setIntegrationsSettings } from "~/stores/settings-store";
import { Card, Row, SelectRow, ToggleRow } from "./panel-parts";

const DIALECT_LABELS: Record<ipc.GrammarDialect, string> = {
  "en-US": "American",
  "en-GB": "British",
  "en-CA": "Canadian",
  "en-AU": "Australian",
  "en-IN": "Indian",
};

export const GrammarPanel: Component = () => {
  const grammar = () => integrationsSettings().grammar;

  const toggle = (enabled: boolean) => {
    setIntegrationsSettings({
      ...integrationsSettings(),
      grammar: { ...grammar(), enabled },
    });
  };

  const setDialect = (language: string) => {
    setIntegrationsSettings({
      ...integrationsSettings(),
      grammar: { ...grammar(), language },
    });
  };

  const [words, { refetch: refetchWords }] = createResource(async () => {
    try {
      return await ipc.grammarListWords();
    } catch (e) {
      notifyError("Couldn't read your personal dictionary", describeIpcError(e));
      return [] as string[];
    }
  });
  const [managing, setManaging] = createSignal(false);
  const [clearing, setClearing] = createSignal(false);

  const removeWord = async (word: string) => {
    try {
      await ipc.grammarRemoveWord(word);
      await refetchWords();
    } catch (e) {
      notifyError("Couldn't remove word", errorText(e));
    }
  };

  const resetIgnored = async () => {
    setClearing(true);
    try {
      await ipc.grammarClearIgnored();
      notifySuccess("Ignored problems restored", "They show again the next time a file is checked.");
    } catch (e) {
      notifyError("Couldn't restore the ignored problems", errorText(e));
    } finally {
      setClearing(false);
    }
  };

  const wordCount = () => {
    const count = words()?.length ?? 0;
    return count === 1 ? "1 word" : `${count} words`;
  };

  return (
    <Card
      title="Spelling and grammar"
      subtitle="Underlines misspelled words in the language of your document, and grammar and style problems in English. Everything is checked on this device. Commands, math and code are left out."
    >
      <ToggleRow
        setting="check-spelling"
        hint="The language comes from the main file of each project. To choose it yourself, open Project settings in the editor."
        checked={grammar().enabled}
        onChange={toggle}
      />
      <Show when={grammar().enabled}>
        <SelectRow
          setting="english-variety"
          hint="For documents that do not name one themselves."
          value={(grammar().language ?? "en-US") as ipc.GrammarDialect}
          options={ipc.GRAMMAR_DIALECTS.map((d) => ({
            value: d,
            label: `${DIALECT_LABELS[d]} (${d})`,
          }))}
          onChange={setDialect}
        />

        <Dictionaries />

        <Row
          setting="personal-dictionary"
          hint={`${wordCount()} you added with "Add to dictionary". They are right in every language.`}
        >
          <Button
            variant="secondary"
            size="sm"
            class="h-8"
            aria-expanded={managing()}
            onClick={() => setManaging((v) => !v)}
          >
            {managing() ? "Done" : "Manage"}
          </Button>
        </Row>
        <Show when={managing()}>
          <div class="px-5 pb-4" data-setting="personal-dictionary">
            <div class="glass-inset rounded-md p-1">
              <Show
                when={(words()?.length ?? 0) > 0}
                fallback={
                  <div class="px-2 py-3 text-center text-xs text-fg-3">
                    No custom words yet.
                  </div>
                }
              >
                <div class="max-h-48 overflow-y-auto">
                  <For each={words()}>
                    {(word) => (
                      <div class="flex items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-[var(--color-control-fill)]">
                        <span class="mono truncate text-sm text-fg-1">{word}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${word}`}
                          class="lift flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-fg-3 hover:text-[var(--color-err)]"
                          onClick={() => inBackground(removeWord(word))}
                        >
                          <X class="ui-icon-sm" />
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </div>
        </Show>

        <Row
          setting="ignored-problems"
          hint='Show every problem again that you dismissed with "Ignore".'
        >
          <Button
            variant="secondary"
            size="sm"
            class="h-8"
            loading={clearing()}
            onClick={() => inBackground(resetIgnored())}
          >
            Restore
          </Button>
        </Row>
      </Show>
    </Card>
  );
};

/** Hunspell dictionaries: English is built in, every other language needs one. */
const Dictionaries: Component = () => {
  onMount(() => inBackground(refreshDictionaries()));
  const [adding, setAdding] = createSignal(false);
  const installed = createMemo(() => dictionaries().filter((d) => d.installed));
  const offers = createMemo(() => dictionaries().filter((d) => !d.installed));

  return (
    <>
      <Row
        setting="dictionaries"
        hint="Every language except English needs one. For English it is optional and adds more words."
      >
        <div class="flex gap-2">
          {/* Mobile file dialogs return handles, not paths next to each other. */}
          <Show when={!isMobilePlatform()}>
            <Button
              variant="ghost"
              size="sm"
              class="h-8"
              onClick={() => inBackground(importDictionary())}
            >
              Import from disk
            </Button>
          </Show>
          <Button
            variant="secondary"
            size="sm"
            class="h-8"
            aria-expanded={adding()}
            onClick={() => setAdding((v) => !v)}
          >
            {adding() ? "Done" : "Add"}
          </Button>
        </div>
      </Row>
      <Show when={installed().length > 0 || adding()}>
        <div class="px-5 pb-4" data-setting="dictionaries">
          <ul class="glass-inset scroll max-h-72 overflow-y-auto rounded-md p-1">
            <For each={installed()}>
              {(d) => (
                <DictionaryRow dictionary={d}>
                  <button
                    type="button"
                    aria-label={`Remove ${d.name}`}
                    title="Remove"
                    class="lift flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-fg-3 hover:text-[var(--color-err)]"
                    onClick={() => inBackground(removeDictionary(d))}
                  >
                    <X class="ui-icon-sm" />
                  </button>
                </DictionaryRow>
              )}
            </For>
            <Show when={adding()}>
              <For each={offers()}>
                {(d) => (
                  <DictionaryRow dictionary={d}>
                    <Button
                      size="sm"
                      aria-label={`Download ${d.name}`}
                      loading={isDownloading(d.id)}
                      onClick={() => inBackground(downloadDictionary(d))}
                    >
                      Download
                    </Button>
                  </DictionaryRow>
                )}
              </For>
              <li class="px-2 py-1.5 text-xs text-fg-3">
                Downloads come from the LibreOffice dictionary collection on GitHub.
              </li>
            </Show>
          </ul>
        </div>
      </Show>
    </>
  );
};

const DictionaryRow: Component<{
  dictionary: ipc.SpellDictionary;
  children: JSX.Element;
}> = (props) => (
  <li class="flex items-center justify-between gap-3 rounded px-2 py-1.5 hover:bg-[var(--color-control-fill)]">
    <div class="min-w-0">
      <div class="truncate text-sm text-fg-1">{props.dictionary.name}</div>
      <div class="text-xs text-fg-3">{describeDictionary(props.dictionary)}</div>
    </div>
    {props.children}
  </li>
);
