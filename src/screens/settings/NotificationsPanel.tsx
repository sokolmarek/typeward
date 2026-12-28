import type { Component } from "solid-js";
import { For, Show } from "solid-js";
import { Switch } from "~/components/forms/Switch";
import { SoonBadge } from "~/components/primitives/SoonBadge";
import { Card, ToggleRow } from "./panel-parts";

export const NotificationsPanel: Component = () => {
  const prefs = [
    { label: "@ mentions", hint: "Someone names you in a comment or review.", inApp: true, email: true, push: true },
    { label: "Comment replies", hint: "Replies to threads you participate in.", inApp: true, email: true, push: false },
    { label: "Review requested", hint: "A collaborator asks you to read a draft.", inApp: true, email: true, push: true },
    { label: "Compile failures", hint: "Background compile fails on a project you own.", inApp: true, email: false, push: false },
    { label: "Project shared with you", hint: "", inApp: true, email: true, push: false },
    { label: "Weekly writing summary", hint: "Sent every Sunday with stats and goals.", inApp: false, email: true, push: false },
  ];
  return (
    <div class="space-y-3">
      <Card
        title="Notifications"
        subtitle="Preview only. Notification delivery isn't built yet, so these controls are disabled."
        action={<SoonBadge />}
      >
        <div
          class="label-xs grid items-center gap-4 px-5 pb-2 pt-3 uppercase tracking-wider text-fg-3"
          style={{ "grid-template-columns": "1fr 64px 64px 64px" }}
        >
          <div />
          <div class="text-center">In-app</div>
          <div class="text-center">Email</div>
          <div class="text-center">Push</div>
        </div>
        <For each={prefs}>
          {(p) => (
            <div
              class="grid items-center gap-4 border-t border-glass-stroke px-5 py-3"
              style={{ "grid-template-columns": "1fr 64px 64px 64px" }}
            >
              <div>
                <div class="text-base font-medium text-fg-1">{p.label}</div>
                <Show when={p.hint}>
                  <div class="mt-0.5 text-xs text-fg-3">{p.hint}</div>
                </Show>
              </div>
              <div class="flex justify-center">
                <Switch checked={p.inApp} onChange={() => {}} disabled />
              </div>
              <div class="flex justify-center">
                <Switch checked={p.email} onChange={() => {}} disabled />
              </div>
              <div class="flex justify-center">
                <Switch checked={p.push} onChange={() => {}} disabled />
              </div>
            </div>
          )}
        </For>
      </Card>
      <Card
        title="Quiet hours"
        subtitle="Pause email and push outside writing time. Disabled until delivery exists."
        action={<SoonBadge />}
      >
        <ToggleRow
          label="Quiet hours"
          checked={false}
          onChange={() => {}}
          disabled
        />
      </Card>
    </div>
  );
};
