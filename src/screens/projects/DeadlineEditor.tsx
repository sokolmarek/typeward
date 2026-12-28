import { CalendarClock } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createMemo, createSignal } from "solid-js";
import { Switch } from "~/components/forms/Switch";
import { TextField } from "~/components/forms/TextField";
import { DEADLINE_TONE_COLOR, deadlineStatus } from "~/lib/deadlines";
import { installDismiss } from "~/lib/dismiss";

/**
 * Deadline chip + date popover. Shows the deadline (color-coded by urgency) or
 * a hover-revealed "deadline" affordance when unset. Lives inside clickable
 * project cards, so every interaction stops propagation to avoid opening the
 * project underneath.
 */
export const DeadlineEditor: Component<{
  deadline?: string;
  onChange: (deadline: string | null) => void;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  // The switch needs its own state rather than deriving from props.deadline:
  // "on with no date yet" is a real intermediate the user passes through every
  // time they enable a deadline, and a derived value would snap back to off the
  // moment the date field is cleared mid-edit.
  const [enabled, setEnabled] = createSignal(false);
  let rootRef: HTMLDivElement | undefined;
  let dateRef: HTMLInputElement | undefined;
  installDismiss(() => rootRef, open, () => setOpen(false));
  const status = createMemo(() => deadlineStatus(props.deadline));

  const toggle = (on: boolean) => {
    setEnabled(on);
    // Off clears the stored date; on only reveals the field, so a project stays
    // deadline-less until one is actually picked.
    if (on) queueMicrotask(() => dateRef?.focus());
    else props.onChange(null);
  };

  return (
    <div
      ref={rootRef}
      class="relative flex-shrink-0"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label={status() ? "Change deadline" : "Set a deadline"}
        onClick={() => {
          const next = !open();
          // Re-sync on each open so the switch shows the stored state, not
          // whatever the previous visit to this popover left behind.
          if (next) setEnabled(Boolean(props.deadline));
          setOpen(next);
        }}
        title={
          status()
            ? `Deadline: ${status()!.label} (${status()!.relative}). Click to change.`
            : "Set a deadline"
        }
        class={`flex h-6 w-6 items-center justify-center rounded transition-opacity hover:bg-[var(--color-control-fill)] ${
          status()
            ? ""
            : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
        }`}
        style={{ color: status() ? DEADLINE_TONE_COLOR[status()!.tone] : "var(--color-fg-3)" }}
      >
        <CalendarClock size={13} />
      </button>
      <Show when={open()}>
        <div
          class="glass absolute right-0 top-full z-40 mt-1 flex w-[200px] flex-col gap-2 rounded-lg"
          style={{ padding: "var(--ui-pad-section)", background: "var(--color-popover-bg)" }}
        >
          <Switch label="Deadline" checked={enabled()} onChange={toggle} />
          <Show when={enabled()}>
            <TextField
              ref={(el: HTMLInputElement) => (dateRef = el)}
              label="Deadline"
              hideLabel
              size="sm"
              type="date"
              value={props.deadline ?? ""}
              onInput={(e) => props.onChange(e.currentTarget.value || null)}
            />
            <Show when={status()}>
              <span
                class="mono text-[10px]"
                style={{ color: DEADLINE_TONE_COLOR[status()!.tone] }}
              >
                {status()!.relative}
              </span>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  );
};

