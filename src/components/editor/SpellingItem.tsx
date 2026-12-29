import { Loader2, SpellCheck } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { Match, Show, Switch, createEffect, on } from "solid-js";

import { proseSyntaxForFile } from "~/adapters/languages";
import { STATUS_ITEM } from "~/components/editor/status-item";
import { t, tn } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import {
  describeDictionary,
  dictionarySize,
  dictionaries,
  downloadDictionary,
  isDownloading,
  languageName,
  offersFor,
  refreshDictionaries,
} from "~/stores/dictionary-store";
import { activeFile } from "~/stores/editor-store";
import { grammarReports, grammarTotalCount, isUnchecked } from "~/stores/grammar-store";
import { integrationsSettings, setIntegrationsSettings } from "~/stores/settings-store";
import { revealLogs } from "~/stores/ui-store";

/**
 * Spelling in the status bar: how to get it for the open document, and then what
 * it found. Nothing about the document is looked at, and nothing is downloaded,
 * before the user asks for it here.
 */
export const SpellingItem: Component = () => {
  const enabled = () => integrationsSettings().grammar.enabled;
  const turnOn = () =>
    setIntegrationsSettings({
      ...integrationsSettings(),
      grammar: { ...integrationsSettings().grammar, enabled: true },
    });
  const canCheck = () => {
    const file = activeFile();
    return !!file && proseSyntaxForFile(file.relPath) !== null;
  };

  // Why the active file is not checked comes before what is wrong elsewhere.
  const unchecked = () => {
    const report = grammarReports().get(activeFile()?.relPath ?? "");
    return enabled() && report && isUnchecked(report) ? report : undefined;
  };
  const lacking = () => {
    const report = unchecked();
    return report && !report.unclear ? report.languages[0] : undefined;
  };
  createEffect(
    on(lacking, (language) => {
      if (language && dictionaries().length === 0) inBackground(refreshDictionaries());
    }),
  );
  /** Only when there is nothing to choose. The Logs panel shows a choice. */
  const offer = () => {
    const language = lacking();
    const offers = language ? offersFor(language) : [];
    return offers.length === 1 ? offers[0] : undefined;
  };

  const showProblems = () => revealLogs("grammar");
  const count = grammarTotalCount;
  return (
    <Switch>
      <Match when={!enabled() && canCheck()}>
        <Item onClick={turnOn} title={t("Check the spelling in the language of the document")}>
          {t("Spelling off")}
        </Item>
      </Match>
      <Match when={offer()}>
        {(dictionary) => (
          <Item
            onClick={() => inBackground(downloadDictionary(dictionary()))}
            title={t("Download the {language} dictionary to check the spelling ({details})", {
              language: languageName(dictionary().id),
              details: describeDictionary(dictionary()),
            })}
            dot="var(--color-info)"
            busy={isDownloading(dictionary().id)}
          >
            {isDownloading(dictionary().id)
              ? t("Downloading {language}…", { language: languageName(dictionary().id) })
              : t("Get {language} dictionary, {size}", {
                  language: languageName(dictionary().id),
                  size: dictionarySize(dictionary()),
                })}
          </Item>
        )}
      </Match>
      <Match when={unchecked()}>
        {(report) => (
          <Item
            onClick={showProblems}
            title={t("Show spelling and grammar problems")}
            dot="var(--color-info)"
          >
            {report().unclear
              ? t("Language not clear")
              : t("No {language} dictionary", { language: languageName(report().languages[0]) })}
          </Item>
        )}
      </Match>
      <Match when={enabled() && count() > 0}>
        <Item
          onClick={showProblems}
          title={t("Show spelling and grammar problems")}
          dot="var(--color-warn)"
        >
          {tn(count(), "{n} problem", "{n} problems")}
        </Item>
      </Match>
    </Switch>
  );
};

const Item: Component<{
  onClick: () => void;
  title: string;
  dot?: string;
  busy?: boolean;
  children: JSX.Element;
}> = (props) => (
  <button
    type="button"
    onClick={() => props.onClick()}
    title={props.title}
    aria-busy={props.busy}
    class={STATUS_ITEM}
  >
    <Show when={props.dot}>
      <span class="h-1.5 w-1.5 rounded-full" style={{ background: props.dot }} />
    </Show>
    <Show when={props.busy} fallback={<SpellCheck size={12} />}>
      <Loader2 size={12} class="animate-spin" />
    </Show>
    {props.children}
  </button>
);
