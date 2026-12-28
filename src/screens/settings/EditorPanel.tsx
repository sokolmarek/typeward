import type { Component } from "solid-js";
import { openSettings } from "~/commands/actions";
import { withShortcut } from "~/commands/registry";
import { Button } from "~/components/primitives/Button";
import {
  editorSettings,
  historyMaxVersions,
  setHistoryMaxVersions,
  updateEditorSetting,
} from "~/stores/settings-store";
import { Card, ListRow, SelectRow, SliderRow, ToggleRow } from "./panel-parts";
import { SECTIONS } from "./settings-index";

const LINE_HEIGHTS = [
  { value: "compact", label: "Compact" },
  { value: "normal", label: "Normal" },
  { value: "relaxed", label: "Relaxed" },
] as const;

const KEYBINDINGS = [
  { value: "none", label: "None" },
  { value: "vim", label: "Vim" },
  { value: "emacs", label: "Emacs" },
] as const;

const FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20];
const TAB_SIZES = [2, 4, 8];
const AUTOSAVE_DELAYS = [300, 500, 1000, 2000];

const withUnit = (values: number[], unit = "") =>
  values.map((value) => ({ value, label: `${value}${unit}` }));

export const EditorPanel: Component = () => (
  <div class="space-y-3">
    <Card title="Editing" subtitle="Behaviour of the source pane.">
      <SelectRow
        setting="font-size"
        value={editorSettings().fontSize}
        options={withUnit(FONT_SIZES, " px")}
        onChange={(v) => updateEditorSetting("fontSize", v)}
      />
      <ToggleRow
        setting="line-wrap"
        checked={editorSettings().lineWrap}
        onChange={(v) => updateEditorSetting("lineWrap", v)}
      />
      <SelectRow
        setting="line-height"
        value={editorSettings().lineHeight}
        options={[...LINE_HEIGHTS]}
        onChange={(v) => updateEditorSetting("lineHeight", v)}
      />
      <SelectRow
        setting="tab-size"
        hint="Indent width in spaces."
        value={editorSettings().tabSize}
        options={withUnit(TAB_SIZES)}
        onChange={(v) => updateEditorSetting("tabSize", v)}
      />
      <ToggleRow
        setting="line-numbers"
        checked={editorSettings().lineNumbers}
        onChange={(v) => updateEditorSetting("lineNumbers", v)}
      />
      <ToggleRow
        setting="active-line"
        checked={editorSettings().highlightActiveLine}
        onChange={(v) => updateEditorSetting("highlightActiveLine", v)}
      />
      <ToggleRow
        setting="autocomplete"
        hint="Offers snippets while you type, and expands their triggers with Tab. Off or on, \ref and \cite keys and language servers keep completing."
        checked={editorSettings().autocomplete}
        onChange={(v) => updateEditorSetting("autocomplete", v)}
      />
      <ToggleRow
        setting="bracket-matching"
        hint="Highlight the matching bracket at the cursor, and the matching \begin or \end in LaTeX."
        checked={editorSettings().bracketMatching}
        onChange={(v) => updateEditorSetting("bracketMatching", v)}
      />
      <ToggleRow
        setting="auto-close"
        hint="Insert the closing bracket or quote. In LaTeX, \begin{name} also gets its \end{name}, and renaming one renames the other."
        checked={editorSettings().autoCloseBrackets}
        onChange={(v) => updateEditorSetting("autoCloseBrackets", v)}
      />
      <ToggleRow
        setting="math-preview"
        hint="Show the formula at the cursor, or under the pointer, as it will be typeset. LaTeX only."
        checked={editorSettings().mathPreview}
        onChange={(v) => updateEditorSetting("mathPreview", v)}
      />
      <SelectRow
        setting="keybindings"
        hint="Vim or Emacs keys for the source. Emacs keys win over the app's shortcuts there, except over Compile and the command palette, and C-x C-s saves."
        value={editorSettings().keybindings}
        options={[...KEYBINDINGS]}
        onChange={(v) => updateEditorSetting("keybindings", v)}
      />
      <ToggleRow
        setting="visual-latex"
        hint={
          withShortcut(
            "Edit .tex files as a formatted document; markup stays hidden",
            "core.toggleVisualMode",
          ) + "."
        }
        checked={editorSettings().visualModeLatex}
        onChange={(v) => updateEditorSetting("visualModeLatex", v)}
      />
      <ListRow
        label={SECTIONS["int-grammar"].label}
        hint="The check, its languages, and the dictionaries have a page of their own."
      >
        <Button
          variant="secondary"
          size="sm"
          class="h-8"
          data-section-link
          aria-label={`Open ${SECTIONS["int-grammar"].label}`}
          onClick={() => openSettings("int-grammar")}
        >
          Open
        </Button>
      </ListRow>
    </Card>

    <Card title="Saving" subtitle="What happens to your changes while you write.">
      <ToggleRow
        setting="autosave"
        hint="Write changes to disk automatically after an idle pause."
        checked={editorSettings().autosaveEnabled}
        onChange={(v) => updateEditorSetting("autosaveEnabled", v)}
      />
      <SelectRow
        setting="autosave-delay"
        hint="Idle time before changes are saved (crash-recovery snapshot when autosave is off)."
        value={editorSettings().autosaveDelayMs}
        options={withUnit(AUTOSAVE_DELAYS, " ms")}
        onChange={(v) => updateEditorSetting("autosaveDelayMs", v)}
      />
      <SliderRow
        setting="history-versions"
        value={historyMaxVersions()}
        onChange={setHistoryMaxVersions}
        min={10}
        max={200}
        step={5}
        hint={`Every save keeps a version of the file on this device, at most one every five minutes. ${withShortcut("Project history", "core.fileHistory")} in the top bar of the editor shows and restores them.`}
      />
    </Card>
  </div>
);
