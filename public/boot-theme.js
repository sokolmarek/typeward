/*
 * Classic script referenced directly from index.html and served verbatim from
 * public/ — deliberately OUTSIDE the Vite bundle graph. As a module it would
 * be merged into the app entry, and ES import ordering would delay the
 * re-tint until the entire boot graph had been fetched and parsed — exactly
 * the window it exists to cover. Inline would be cleaner still, but the CSP
 * is `script-src 'self'`.
 *
 * Re-tints the boot splash to the persisted theme so users on a non-default
 * theme don't get a cream flash while the bundle loads. Keep the palette
 * rows in sync with each theme's bg / fg-1 / fg-3 tokens.
 */

(function () {
  // Platform stamp for platform-scoped CSS (tokens.css keys macOS font
  // smoothing off it). Done here so it also covers the boot splash text.
  // Android calls itself Linux too, but Chromium draws the page there.
  try {
    var platform = navigator.platform || navigator.userAgent || "";
    if (/Mac|iPhone|iPad|iPod/i.test(platform)) {
      document.documentElement.setAttribute("data-platform", "macos");
    } else if (/Linux/i.test(platform) && !/Android/i.test(navigator.userAgent)) {
      document.documentElement.setAttribute("data-platform", "linux");
    }
  } catch {
    // Leave the attribute off — the default rendering applies.
  }

  // The size of the page on a tablet. Kept by src/lib/interface-size.ts, which
  // writes the same tag once the settings are loaded.
  try {
    var size = Number(localStorage.getItem("typeward.pageSize"));
    if (/Android/i.test(navigator.userAgent) && size > 100 && size <= 150) {
      document.querySelector('meta[name="viewport"]').content =
        "width=device-width, initial-scale=" + size / 100 + ", minimum-scale=" + size / 100 + ", viewport-fit=cover";
      document.documentElement.style.setProperty("--page-scale", String(size / 100));
    }
  } catch {
    // Starts at the normal size.
  }

  var SPLASH = {
    light: ["#ffffff", "#1a1d21", "#626970", "rgba(26, 29, 33, 0.12)"],
    dark: ["#1e1e1e", "#d4d4d4", "#9ba0a4", "rgba(255, 255, 255, 0.08)"],
    daylight: ["#f8f4ea", "#22211e", "#696358", "rgba(34, 33, 30, 0.12)"],
    lamplight: ["#0d0c0a", "#ede6d8", "rgba(237, 230, 216, 0.66)", "rgba(255, 255, 255, 0.08)"],
    aurora: ["#0a0b0f", "#e6e8ec", "#989faa", "rgba(255, 255, 255, 0.08)"],
    paper: ["#faf9f6", "#0b0e14", "#58667b", "rgba(15, 23, 42, 0.12)"],
  };

  try {
    var raw = localStorage.getItem("typeward.theme");
    var theme = raw ? JSON.parse(raw).theme : undefined;
    // Mirrors resolveTheme in theme-store.ts (lockstep — this script can't
    // import it): "system" follows the OS, daylight when light, lamplight
    // when dark. Nothing persisted keeps the Daylight defaults in index.html.
    if (theme === "system") {
      theme =
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "lamplight"
          : "daylight";
    }
    var palette = theme ? SPLASH[theme] : undefined;
    if (palette) {
      var style = document.documentElement.style;
      style.setProperty("--boot-bg", palette[0]);
      style.setProperty("--boot-fg", palette[1]);
      style.setProperty("--boot-dim", palette[2]);
      style.setProperty("--boot-ring", palette[3]);
    }
  } catch {
    // No storage / corrupt JSON — the Daylight defaults in index.html apply.
  }
})();
