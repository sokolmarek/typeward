import type { Component } from "solid-js";
import { For, Show, onMount } from "solid-js";
import { openSettings } from "~/commands/actions";
import { Button } from "~/components/primitives/Button";
import { inBackground } from "~/lib/in-background";
import { isMobilePlatform } from "~/lib/platform";
import {
  describeDictionary,
  dictionaries,
  downloadDictionary,
  isDownloading,
  languageName,
  offersFor,
  refreshDictionaries,
} from "~/stores/dictionary-store";

/** One line about a language without a dictionary, with the way to get one. */
export const MissingDictionary: Component<{ language: string }> = (props) => {
  onMount(() => inBackground(refreshDictionaries()));
  const offers = () => offersFor(props.language);
  return (
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-fg-2">
      <span>{languageName(props.language)} has no dictionary on this device yet.</span>
      <For
        each={offers()}
        fallback={
          <Show when={dictionaries().length > 0 && !isMobilePlatform()}>
            <Button size="sm" onClick={() => openSettings("int-grammar")}>
              Import one in Settings
            </Button>
          </Show>
        }
      >
        {(offer) => (
          <span class="inline-flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              loading={isDownloading(offer.id)}
              onClick={() => inBackground(downloadDictionary(offer))}
            >
              Download {offer.name}
            </Button>
            <span class="text-xs text-fg-3">{describeDictionary(offer)}</span>
          </span>
        )}
      </For>
    </div>
  );
};
