import { Select as KSelect } from "@kobalte/core/select";
import type { Component } from "solid-js";
import { Show, createMemo, createSignal } from "solid-js";

import type { ProjectFormat } from "~/adapters/types";
import { SelectControl, SelectRoot } from "~/components/forms/Select";
import { t } from "~/i18n";
import {
  ENGLISH,
  documentLanguageName,
  documentLanguages,
  hasDocumentLanguage,
  systemDocumentLanguage,
} from "~/lib/document-language";

/** The choice of a language for a new document, which a format may not have. */
export function createDocumentLanguage(format: () => ProjectFormat) {
  const [wanted, setWanted] = createSignal(systemDocumentLanguage());
  const has = () => hasDocumentLanguage(format(), wanted());
  return {
    format,
    choose: setWanted,
    /** What to create the document with. */
    language: () => (has() ? wanted() : ENGLISH),
    /** The language that was wanted, when this format does not have it. */
    unavailable: () => (has() ? undefined : wanted()),
    reset: () => setWanted(systemDocumentLanguage()),
  };
}

export const DocumentLanguage: Component<{
  choice: ReturnType<typeof createDocumentLanguage>;
}> = (props) => {
  const options = createMemo(() => documentLanguages(props.choice.format()));
  return (
    <div class="flex flex-col gap-1">
      <SelectRoot
        options={options()}
        value={props.choice.language()}
        onChange={props.choice.choose}
        class="flex flex-col items-start gap-1"
      >
        <KSelect.Label class="text-sm font-medium text-fg-2">{t("Document language")}</KSelect.Label>
        <SelectControl />
      </SelectRoot>
      <Show
        when={props.choice.unavailable()}
        fallback={
          <span class="text-xs text-fg-3">
            {t(
              'Sets hyphenation and words such as "Contents". You can change it in the document later.',
            )}
          </span>
        }
      >
        {(tag) => (
          <span class="text-xs text-fg-3">
            {t("{language} can be set up in Typst projects only.", {
              language: documentLanguageName(tag()),
            })}
          </span>
        )}
      </Show>
    </div>
  );
};
