/**
 * Settings -> Profile: who the user is on this machine. Everything here is
 * local — the fields feed new-project authorship (template variables), and
 * the picture is a file Rust copied into app data. Git commit identity is
 * NOT sourced from here — that comes from the user's own gitconfig.
 */

import { User } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createMemo, createSignal } from "solid-js";

import { TextField } from "~/components/forms/TextField";
import { Button } from "~/components/primitives/Button";
import { t } from "~/i18n";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { fileUrlFromPath } from "~/lib/file-url";
import { inBackground } from "~/lib/in-background";
import { pickFiles } from "~/lib/pick-files";
import { notifyError } from "~/lib/toast";
import {
  type ProfileFields,
  noteProfileAvatar,
  profile,
  profileAvatarPath,
  setProfile,
} from "~/stores/settings-store";
import { Card, Row } from "./panel-parts";
import { SETTINGS } from "./settings-index";

/** Up to two letters from the display name, falling back to the email's local
 *  part. Empty when neither has one, which swaps in the placeholder icon. */
function initialsFor(name: string, email: string): string {
  const source = name.trim() || email.trim().split("@")[0] || "";
  return source
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0].toUpperCase())
    .join("");
}

const PICTURE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];

export const ProfileSection: Component = () => {
  const [busy, setBusy] = createSignal(false);
  // The stored file keeps one name per format, so replacing a picture with the
  // same extension leaves the URL identical and the webview would keep serving
  // the previous bytes out of cache. Seeded from the clock rather than 0: a
  // per-session counter replays the same URLs every launch (`avatar.png?v=1`
  // for the second PNG ever picked), and the asset handler sends no
  // Cache-Control, so heuristic freshness could still serve the old image.
  const [pictureVersion, setPictureVersion] = createSignal(Date.now());

  const pictureSrc = createMemo(() => {
    const path = profileAvatarPath();
    return path ? `${fileUrlFromPath(path)}?v=${pictureVersion()}` : null;
  });

  const initials = () => initialsFor(profile().displayName, profile().email);

  const update = (patch: Partial<ProfileFields>) => {
    setProfile({ ...profile(), ...patch });
  };

  const changePicture = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      const [picked] = await pickFiles("image", {
        multiple: false,
        filters: [{ name: t("Image"), extensions: PICTURE_EXTENSIONS }],
        title: t("Choose a profile picture"),
      });
      if (!picked) return;
      noteProfileAvatar(await ipc.setProfileAvatar(picked));
      setPictureVersion((v) => v + 1);
    } catch (e) {
      notifyError(t("Couldn't set the picture"), describeIpcError(e));
    } finally {
      setBusy(false);
    }
  };

  const removePicture = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      await ipc.clearProfileAvatar();
      noteProfileAvatar(null);
    } catch (e) {
      notifyError(t("Couldn't remove the picture"), describeIpcError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="space-y-3">
      <Card
        title={t("Profile")}
        subtitle={t("Stored on this machine. Fills in new projects and signs your review comments.")}
      >
        <Row
          setting="picture"
          hint={t("PNG, JPEG, WebP, or GIF up to 8 MB. The image is copied into Typeward's data folder, so moving the original doesn't break it.")}
        >
          <div class="flex items-center gap-2">
            <div
              class="flex h-12 w-12 flex-shrink-0 items-center justify-center overflow-hidden rounded-full border border-glass-stroke bg-[var(--color-control-fill)]"
              aria-hidden="true"
            >
              <Show
                when={pictureSrc()}
                fallback={
                  <Show
                    when={initials()}
                    fallback={<User class="ui-icon-menu text-fg-3" />}
                  >
                    <span class="text-sm font-semibold text-fg-2">
                      {initials()}
                    </span>
                  </Show>
                }
              >
                <img
                  src={pictureSrc()!}
                  alt=""
                  class="h-full w-full object-cover"
                />
              </Show>
            </div>
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              onClick={() => inBackground(changePicture())}
            >
              {t("Change picture")}
            </Button>
            <Show when={profileAvatarPath()}>
              <Button
                variant="ghost"
                size="sm"
                class="h-8"
                onClick={() => inBackground(removePicture())}
              >
                {t("Remove")}
              </Button>
            </Show>
          </div>
        </Row>

        <div class="flex flex-col gap-3 border-t border-glass-stroke px-5 py-3.5">
          <div class="flex gap-2">
            <div class="min-w-0 flex-1" data-setting="display-name">
              <TextField
                label={SETTINGS["display-name"].label}
                size="sm"
                type="text"
                value={profile().displayName}
                onInput={(e) => update({ displayName: e.currentTarget.value })}
              />
            </div>
            <div class="min-w-0 flex-1" data-setting="email">
              <TextField
                label={SETTINGS.email.label}
                size="sm"
                type="email"
                placeholder={t("e.g. {example}", { example: "you@example.com" })}
                value={profile().email}
                onInput={(e) => update({ email: e.currentTarget.value })}
              />
            </div>
          </div>
          <div data-setting="affiliation">
            <TextField
              label={SETTINGS.affiliation.label}
              size="sm"
              type="text"
              placeholder={t("e.g. Department of Physics")}
              value={profile().affiliation}
              onInput={(e) => update({ affiliation: e.currentTarget.value })}
            />
          </div>
          <p class="text-xs leading-relaxed text-fg-3">
            {t("The name and affiliation fill in templates that ask for them. The name also signs your review comments, so anyone you share a project folder with sees it. It starts as your computer account name. Git commits use the identity from your git config.")}
          </p>
        </div>
      </Card>
    </div>
  );
};
