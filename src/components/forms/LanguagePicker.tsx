import { Select as KSelect } from "@kobalte/core/select";
import type { Component } from "solid-js";
import { SelectControl, SelectRoot } from "~/components/forms/Select";
import { LANGUAGE_IDS, type LanguageSetting, languageOf } from "~/i18n/languages";
import { languageSetting, setLanguage, t } from "~/i18n";
import { inBackground } from "~/lib/in-background";

/** What there is to choose. Every language goes by its own name. */
export const languageOptions = (): { value: LanguageSetting; label: string }[] => [
  { value: "system", label: t("Language of the system") },
  ...LANGUAGE_IDS.map((id) => {
    const { name, draft } = languageOf(id);
    return { value: id, label: draft ? t("{language} (draft)", { language: name }) : name };
  }),
];

/** The choice on the first run, where there is no row of the settings around it. */
export const LanguagePicker: Component<{ class?: string }> = (props) => (
  <SelectRoot
    options={languageOptions()}
    value={languageSetting()}
    onChange={(value) => inBackground(setLanguage(value))}
    class={props.class}
  >
    <KSelect.Label class="sr-only">{t("Language")}</KSelect.Label>
    <SelectControl />
  </SelectRoot>
);
