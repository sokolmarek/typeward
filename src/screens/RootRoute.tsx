import { useNavigate } from "@solidjs/router";
import type { Component } from "solid-js";
import { createEffect } from "solid-js";
import { onboarded, settingsLoadFailed, settingsLoaded } from "~/stores/settings-store";

/**
 * `/`, where the app starts: to the first run for a new user, else to the library.
 *
 * It waits for the settings, or a fresh install flashes the library first. When
 * they could not be read, `onboarded()` is only a default and says nothing about
 * this user, so they get the library and the Retry notification.
 *
 * The library is not shown here itself. It would be mounted anew by the first
 * command that goes to `/projects`, and lose the dialog that command had opened.
 */
export const RootRoute: Component = () => {
  const navigate = useNavigate();
  createEffect(() => {
    if (!settingsLoaded()) return;
    const isNew = !settingsLoadFailed() && !onboarded();
    navigate(isNew ? "/onboarding" : "/projects", { replace: true });
  });
  return null;
};
