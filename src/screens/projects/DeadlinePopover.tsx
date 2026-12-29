import { CalendarClock } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createSignal, onCleanup } from "solid-js";
import type { Project } from "~/adapters/types";
import { Switch } from "~/components/forms/Switch";
import { AnchoredPopover } from "~/components/projects/AnchoredPopover";
import { t } from "~/i18n";
import { date } from "~/i18n/format";
import {
  DEADLINE_TONE_COLOR,
  deadlineStatus,
  isPlausibleDeadline,
  parseDeadline,
} from "~/lib/deadlines";
import { describeIpcError } from "~/lib/errors";
import { notifyError, notifyInfo } from "~/lib/toast";
import { setDeadline } from "~/stores/projects-store";
import { touchAffordances } from "~/stores/viewport-store";
import { DateField } from "./DateField";

const POPOVER_WIDTH = 200;

/** Where the popover of a card or row goes, in window coordinates. */
export type OpenDeadline = (x: number, y: number) => void;

/** The calendar button of a card or row, colored by how close the deadline is. */
export const DeadlineButton: Component<{ deadline?: string; onOpen: OpenDeadline }> = (props) => {
  const status = () => deadlineStatus(props.deadline);
  return (
    <button
      type="button"
      data-deadline-toggle
      aria-label={status() ? t("Change deadline") : t("Set a deadline")}
      aria-haspopup="dialog"
      title={
        status()
          ? t("Deadline: {date} ({when}). Click to change.", {
              date: status()!.label,
              when: status()!.relative,
            })
          : t("Set a deadline")
      }
      onClick={(e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        props.onOpen(r.right - POPOVER_WIDTH, r.bottom + 4);
      }}
      // A finger has no hover to reveal it with.
      class={`flex flex-shrink-0 items-center justify-center rounded transition-opacity hover:bg-[var(--color-control-fill)] ${
        touchAffordances()
          ? "h-11 w-11"
          : `h-6 w-6 ${
              status()
                ? ""
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            }`
      }`}
      style={{ color: status() ? DEADLINE_TONE_COLOR[status()!.tone] : "var(--color-fg-3)" }}
    >
      <CalendarClock size={13} />
    </button>
  );
};

/**
 * Sets the deadline of one project. A date field reports a date for every digit
 * of the year, on both `input` and `change`, so the text stays here and is saved
 * when the field is left, on Enter, and when the popover closes.
 */
export const DeadlinePopover: Component<{
  project: Project;
  x: number;
  y: number;
  onClose: () => void;
}> = (props) => {
  const { rootPath, name } = props.project;
  const [saved, setSaved] = createSignal(props.project.deadline ?? "");
  const [draft, setDraft] = createSignal(saved());
  // Not derived from the date: "on with no date yet" is where everybody passes
  // through who sets a first deadline.
  const [enabled, setEnabled] = createSignal(saved() !== "");
  const [error, setError] = createSignal<string>();
  let field: HTMLInputElement | undefined;

  const save = (next: string) => {
    if (next === saved()) return;
    const before = saved();
    setSaved(next);
    setDeadline(rootPath, next || null).catch((e: unknown) => {
      setSaved(before);
      notifyError(t("Couldn't save the deadline"), describeIpcError(e));
    });
  };

  /** Save the typed date. Returns what is wrong with it when it cannot be. */
  const commit = (): string | undefined => {
    if (!enabled()) return undefined;
    // A half-typed date reads as empty.
    if (field?.validity.badInput) return t("Enter the whole date.");
    if (draft() !== "" && draft() !== saved() && !isPlausibleDeadline(draft())) {
      return t("Enter a year from 2000 to 2099.");
    }
    save(draft());
    return undefined;
  };

  onCleanup(() => {
    if (!commit()) return;
    const due = parseDeadline(saved());
    notifyInfo(
      t("Deadline not changed"),
      due
        ? t("{name} is still due on {date}.", { name, date: date(due, { dateStyle: "medium" }) })
        : t("{name} still has no deadline.", { name }),
    );
  });

  const toggle = (on: boolean) => {
    setEnabled(on);
    setError(undefined);
    if (on) {
      queueMicrotask(() => field?.focus());
    } else {
      setDraft("");
      save("");
    }
  };

  const status = () => (isPlausibleDeadline(draft()) ? deadlineStatus(draft()) : null);

  return (
    <AnchoredPopover
      label={t("Deadline of {name}", { name })}
      x={props.x}
      y={props.y}
      width={POPOVER_WIDTH}
      onClose={props.onClose}
      ignoreSelector="[data-deadline-toggle]"
    >
      <Switch label={t("Deadline")} checked={enabled()} onChange={toggle} />
      <Show when={enabled()}>
        <DateField
          ref={(el: HTMLInputElement) => (field = el)}
          autofocus
          label={t("Deadline")}
          hideLabel
          size="sm"
          class="w-full"
          value={draft()}
          error={error()}
          onInput={(e) => {
            setDraft(e.currentTarget.value);
            setError(undefined);
          }}
          onBlur={() => setError(commit())}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            const problem = commit();
            setError(problem);
            if (!problem) props.onClose();
          }}
        />
        <Show when={status()}>
          {(s) => (
            <span class="mono text-[10px]" style={{ color: DEADLINE_TONE_COLOR[s().tone] }}>
              {s().relative}
            </span>
          )}
        </Show>
      </Show>
    </AnchoredPopover>
  );
};
