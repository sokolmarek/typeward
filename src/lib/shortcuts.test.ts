import { describe, expect, it, vi } from "vitest";
import {
  formatShortcutForDisplay,
  isCommandKey,
  matches,
  normalizeShortcut,
  sameShortcut,
  shortcutFromEvent,
  shortcutTokens,
} from "./shortcuts";

// The `isMac` flag is decided once at module load from navigator.platform.
// vitest's jsdom env reports a non-Mac platform, so these tests cover the
// non-Mac branch; the Mac branch is covered by inspection.

const event = (init: KeyboardEventInit): KeyboardEvent =>
  new KeyboardEvent("keydown", init);

describe("shortcuts.matches", () => {
  it("matches Mod+K on non-Mac via ctrlKey", () => {
    expect(matches(event({ key: "k", ctrlKey: true }), "Mod+K")).toBe(true);
  });

  it("does not match Mod+K without the modifier", () => {
    expect(matches(event({ key: "k" }), "Mod+K")).toBe(false);
  });

  it("respects Shift requirement", () => {
    expect(
      matches(event({ key: "P", ctrlKey: true, shiftKey: true }), "Mod+Shift+P"),
    ).toBe(true);
    expect(matches(event({ key: "p", ctrlKey: true }), "Mod+Shift+P")).toBe(
      false,
    );
  });

  it("normalizes Escape/Enter aliases", () => {
    expect(matches(event({ key: "Escape" }), "Escape")).toBe(true);
    expect(matches(event({ key: "Enter", ctrlKey: true }), "Mod+Enter")).toBe(
      true,
    );
  });

  it("finds a bracket by its place where the layout has none on it", () => {
    // Shift changes the character, and a Czech keyboard has "ú" there.
    for (const key of ["{", "ú", "/"]) {
      const e = event({ key, code: "BracketLeft", ctrlKey: true, shiftKey: true });
      expect(matches(e, "Mod+Shift+[")).toBe(true);
      expect(matches(e, "Mod+Shift+]")).toBe(false);
    }
  });

  it("leaves a character typed with AltGr alone", () => {
    const e = event({
      key: "[",
      code: "KeyF",
      ctrlKey: true,
      altKey: true,
      modifierAltGraph: true,
    });
    expect(matches(e, "Mod+Alt+[")).toBe(false);
  });

  it("returns false when no key is in the shortcut", () => {
    expect(matches(event({ key: "k", ctrlKey: true }), "Mod+Shift+")).toBe(
      false,
    );
  });

  it("matches literal Ctrl combos off-Mac via ctrlKey", () => {
    // Off-Mac, Mod and literal Ctrl share the physical key, so the tab-cycle
    // bindings behave identically to a Mod combo here.
    expect(matches(event({ key: "Tab", ctrlKey: true }), "Ctrl+Tab")).toBe(true);
    expect(matches(event({ key: "Tab" }), "Ctrl+Tab")).toBe(false);
    expect(
      matches(event({ key: "Tab", ctrlKey: true, shiftKey: true }), "Ctrl+Shift+Tab"),
    ).toBe(true);
    expect(
      matches(event({ key: "Tab", ctrlKey: true }), "Ctrl+Shift+Tab"),
    ).toBe(false);
  });
});

describe("shortcuts display helpers", () => {
  it("renders Mod+K as Ctrl+K on non-Mac", () => {
    expect(formatShortcutForDisplay("Mod+K")).toBe("Ctrl+K");
  });

  it("splits into per-key tokens for <kbd> chips", () => {
    expect(shortcutTokens("Mod+Shift+Enter")).toEqual(["Ctrl", "Shift", "↵"]);
  });

  it("renders literal Ctrl as Ctrl off-Mac", () => {
    expect(formatShortcutForDisplay("Ctrl+Tab")).toBe("Ctrl+Tab");
    expect(shortcutTokens("Ctrl+Shift+Tab")).toEqual(["Ctrl", "Shift", "Tab"]);
  });

  it("falls back to the raw string when shortcut has no key after modifiers", () => {
    // "Mod+" parses to a modifier with no key → null → return raw input.
    expect(formatShortcutForDisplay("Mod+")).toBe("Mod+");
    expect(shortcutTokens("Mod+")).toEqual(["Mod+"]);
  });

  it("treats a bare key as a no-modifier shortcut", () => {
    expect(formatShortcutForDisplay("Escape")).toBe("esc");
  });
});

// Smoke-test the Mac branch by stubbing navigator.platform before re-import.
describe("shortcuts on Mac", () => {
  it("renders Mod+K as ⌘K when running on Mac", async () => {
    vi.resetModules();
    Object.defineProperty(globalThis.navigator, "platform", {
      configurable: true,
      get: () => "MacIntel",
    });
    const mod = await import("./shortcuts");
    expect(mod.isMac).toBe(true);
    expect(mod.formatShortcutForDisplay("Mod+K")).toBe("⌘K");
    // Multi-modifier order follows the HIG: ⌥⇧⌘ with Command last.
    expect(mod.formatShortcutForDisplay("Mod+Shift+F")).toBe("⇧⌘F");
    expect(mod.shortcutTokens("Mod+Shift+Enter")).toEqual(["⇧", "⌘", "↵"]);
    expect(
      mod.matches(
        new KeyboardEvent("keydown", { key: "k", metaKey: true }),
        "Mod+K",
      ),
    ).toBe(true);
    // Literal Ctrl stays the physical Control key on Mac — never folds
    // into ⌘ — and renders as ⌃ (first in the HIG order).
    expect(
      mod.matches(
        new KeyboardEvent("keydown", { key: "Tab", ctrlKey: true }),
        "Ctrl+Tab",
      ),
    ).toBe(true);
    expect(
      mod.matches(
        new KeyboardEvent("keydown", { key: "Tab", metaKey: true }),
        "Ctrl+Tab",
      ),
    ).toBe(false);
    expect(mod.formatShortcutForDisplay("Ctrl+Tab")).toBe("⌃Tab");
    // Restore for any later tests.
    Object.defineProperty(globalThis.navigator, "platform", {
      configurable: true,
      get: () => "Win32",
    });
  });
});

describe("a shortcut someone presses", () => {
  const pressed: [string, KeyboardEventInit][] = [
    ["Mod+B", { key: "b", code: "KeyB", ctrlKey: true }],
    ["Mod+Shift+S", { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true }],
    ["Mod+Shift+1", { key: "!", code: "Digit1", ctrlKey: true, shiftKey: true }],
    ["Mod+Alt+[", { key: "[", code: "BracketLeft", ctrlKey: true, altKey: true }],
    ["Mod+Plus", { key: "+", code: "NumpadAdd", ctrlKey: true }],
    ["Alt+Space", { key: " ", code: "Space", altKey: true }],
    ["Alt+ArrowUp", { key: "ArrowUp", code: "ArrowUp", altKey: true }],
    ["Shift+F8", { key: "F8", code: "F8", shiftKey: true }],
  ];

  it("is written so that the same keys match it again", () => {
    for (const [shortcut, init] of pressed) {
      expect(shortcutFromEvent(event(init))).toBe(shortcut);
      expect(matches(event(init), shortcut)).toBe(true);
      expect(normalizeShortcut(shortcut)).toBe(shortcut);
    }
  });

  it("is not there yet while only modifiers are down", () => {
    for (const key of ["Control", "Shift", "Alt", "AltGraph", "Dead", "Process"]) {
      expect(shortcutFromEvent(event({ key, ctrlKey: true }))).toBeNull();
    }
  });

  it("leaves AltGr and the Windows key alone", () => {
    const altGr = { key: "đ", ctrlKey: true, altKey: true, modifierAltGraph: true };
    expect(shortcutFromEvent(event(altGr))).toBeNull();
    expect(shortcutFromEvent(event({ key: "e", metaKey: true }))).toBeNull();
  });
});

describe("comparing shortcuts", () => {
  it("does not depend on the way they are written", () => {
    expect(sameShortcut("Shift+Mod+k", "Mod+Shift+K")).toBe(true);
    expect(sameShortcut("Ctrl+Tab", "Mod+Tab")).toBe(true);
    expect(sameShortcut("Mod+K", "Mod+Shift+K")).toBe(false);
    expect(sameShortcut("", "")).toBe(false);
  });

  it("knows which keys are typing", () => {
    for (const key of ["A", "Shift+A", "Enter", "Shift+Tab", "ArrowUp", "Mod"]) {
      expect(isCommandKey(key)).toBe(false);
    }
    for (const key of ["Mod+A", "Alt+Shift+F", "F8", "Shift+F12", "Ctrl+Tab"]) {
      expect(isCommandKey(key)).toBe(true);
    }
  });
});
