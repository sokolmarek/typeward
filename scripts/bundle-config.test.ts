import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const { bundle } = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));

/** What only a downloaded installer shows. The builds and their tests pass without it. */
describe("the installers", () => {
  it("have a signature that lets macOS offer Open Anyway on Apple silicon", () => {
    expect(bundle.macOS.signingIdentity).toBe("-");
  });

  it("ask Linux for OpenSSL 3, which git2 links to", () => {
    expect(bundle.linux.rpm.depends).toEqual(["libssl.so.3()(64bit)", "libcrypto.so.3()(64bit)"]);
    expect(bundle.linux.deb.depends).toContain("libssl3t64 | libssl3");
  });
});

describe("the Android app", () => {
  const manifest = new DOMParser().parseFromString(
    readFileSync("src-tauri/gen/android/app/src/main/AndroidManifest.xml", "utf8"),
    "text/xml",
  );

  it("turns off the statistics of the WebView", () => {
    const optOut = [...manifest.querySelectorAll("application > meta-data")].find(
      (e) => e.getAttribute("android:name") === "android.webkit.WebView.MetricsOptOut",
    );
    expect(optOut?.getAttribute("android:value")).toBe("true");
  });

  it("is not started again when the device changes, which would lose the open files", () => {
    const activity = manifest.querySelector("activity")!;
    expect(activity.getAttribute("android:configChanges")!.split("|")).toEqual(
      expect.arrayContaining([
        "orientation",
        "screenSize",
        "smallestScreenSize",
        "screenLayout",
        "density",
        "keyboard",
        "keyboardHidden",
        "navigation",
        "touchscreen",
        "uiMode",
        "locale",
        "layoutDirection",
        "fontScale",
        "fontWeightAdjustment",
        "colorMode",
        "assetsPaths",
      ]),
    );
  });
});
