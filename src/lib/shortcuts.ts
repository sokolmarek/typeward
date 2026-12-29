/**
 * Cross-platform keyboard shortcut helpers.
 *
 * Commands declare shortcuts in a normalized form like "Mod+S" or
 * "Mod+Shift+P". "Mod" resolves to ⌘ on Mac and Ctrl elsewhere — that lets
 * the same EditorCommand work on every platform without per-OS branches.
 */

export const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");

interface ParsedShortcut {
  mod: boolean;
  /** Literal Control key ("Ctrl+"), NOT folded into Mod — the physical Ctrl
   * key on every platform. Needed for bindings like Ctrl+Tab, where macOS
   * convention is Control (⌃), never ⌘. */
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /** Lowercased; "enter", "k", "/", etc. */
  key: string;
}

const KEY_ALIASES: Record<string, string> = {
  esc: "escape",
  escape: "escape",
  return: "enter",
  enter: "enter",
  space: " ",
  // "+" separates the parts of a shortcut, so the key needs a name.
  plus: "+",
};

const normalizeKey = (k: string): string => {
  const lower = k.toLowerCase();
  return KEY_ALIASES[lower] ?? lower;
};

const parseShortcut = (shortcut: string): ParsedShortcut | null => {
  const parts = shortcut.split("+").map((p) => p.trim());
  if (parts.length === 0) return null;
  let mod = false;
  let ctrl = false;
  let shift = false;
  let alt = false;
  let key: string | null = null;
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "mod" || lower === "cmd") {
      mod = true;
    } else if (lower === "ctrl" || lower === "control") {
      // Literal Control, distinct from Mod. Off-Mac the two land on the same
      // physical key (see `matches`); on Mac this is ⌃ while Mod is ⌘.
      ctrl = true;
    } else if (lower === "shift") {
      shift = true;
    } else if (lower === "alt" || lower === "option") {
      alt = true;
    } else {
      key = normalizeKey(part);
    }
  }
  if (!key) return null;
  return { mod, ctrl, shift, alt, key };
};

/**
 * The key by its place on the keyboard, for the ones whose character changes:
 * Shift turns "[" into "{" and "1" into "!", many layouts have no key for them
 * at all, and Option types symbols on a Mac.
 */
const keyPlace = (event: KeyboardEvent): string | null => {
  if (event.code === "BracketLeft") return "[";
  if (event.code === "BracketRight") return "]";
  if (/^Digit\d$/.test(event.code)) return event.code.slice(5);
  if (isMac && event.altKey && /^Key[A-Z]$/.test(event.code)) {
    return event.code.slice(3).toLowerCase();
  }
  return null;
};

/**
 * Returns true if the given KeyboardEvent matches the shortcut. Mod is
 * Cmd on Mac and Ctrl elsewhere. We compare against the lowercased
 * `event.key`, which gives us locale-friendly behavior (Shift+/ → "?" still
 * matches "Mod+/" if shift is part of the binding).
 */
export const matches = (event: KeyboardEvent, shortcut: string): boolean => {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return false;
  if (isMac) {
    if (parsed.mod !== event.metaKey) return false;
    if (parsed.ctrl !== event.ctrlKey) return false;
  } else {
    // Off-Mac, Mod and literal Ctrl share the physical Control key — either
    // requirement (or both) resolves to ctrlKey.
    if ((parsed.mod || parsed.ctrl) !== event.ctrlKey) return false;
  }
  if (parsed.shift !== event.shiftKey) return false;
  if (parsed.alt !== event.altKey) return false;
  // Windows reports AltGr as Ctrl+Alt, but what it types is text.
  if (event.getModifierState("AltGraph")) return false;
  return normalizeKey(event.key) === parsed.key || keyPlace(event) === parsed.key;
};

const KEY_NAMES: Record<string, string> = {
  " ": "Space",
  "+": "Plus",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  pageup: "PageUp",
  pagedown: "PageDown",
};

const write = ({ mod, ctrl, alt, shift, key }: ParsedShortcut): string =>
  [
    mod && "Mod",
    ctrl && "Ctrl",
    alt && "Alt",
    shift && "Shift",
    KEY_NAMES[key] ?? key.charAt(0).toUpperCase() + key.slice(1),
  ]
    .filter(Boolean)
    .join("+");

/** The one way to write a shortcut, or null for something that is not one. */
export const normalizeShortcut = (shortcut: string): string | null => {
  const parsed = parseShortcut(shortcut);
  return parsed && write(parsed);
};

/** Whether both are the same keys. "Mod" and "Ctrl" are, except on a Mac. */
export const sameShortcut = (a: string, b: string): boolean => {
  const [x, y] = [a, b].map((shortcut) => {
    const parsed = parseShortcut(shortcut);
    if (!parsed) return null;
    return write(isMac ? parsed : { ...parsed, mod: parsed.mod || parsed.ctrl, ctrl: false });
  });
  return x !== null && x === y;
};

/**
 * Whether pressing it can never be a part of typing: it holds a modifier other
 * than Shift, or is a function key.
 */
export const isCommandKey = (shortcut: string): boolean => {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return false;
  return parsed.mod || parsed.ctrl || parsed.alt || /^f\d{1,2}$/.test(parsed.key);
};

// Modifiers and locks alone, and what a dead key or an input method reports.
const NOT_A_KEY =
  /^(control|shift|alt|altgraph|meta|os|fn|fnlock|capslock|numlock|scrolllock|dead|process|compose|unidentified)$/;

/** The shortcut someone pressed, or null while there is no whole one yet. */
export const shortcutFromEvent = (event: KeyboardEvent): string | null => {
  const key = keyPlace(event) ?? normalizeKey(event.key);
  if (NOT_A_KEY.test(key) || event.getModifierState("AltGraph")) return null;
  // The Windows key belongs to the system.
  if (!isMac && event.metaKey) return null;
  return write({
    mod: isMac ? event.metaKey : event.ctrlKey,
    ctrl: isMac && event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
    key,
  });
};

const KEY_DISPLAY: Record<string, string> = {
  enter: "↵",
  escape: "esc",
  tab: "Tab",
  delete: "Del",
  backspace: isMac ? "⌫" : "Backspace",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  pageup: "PgUp",
  pagedown: "PgDn",
  home: "Home",
  end: "End",
  insert: "Ins",
  " ": "Space",
};

// Mac glyphs follow the HIG menu order Control–Option–Shift–Command:
// ⌃⌥⇧⌘ with ⌘ last — "⇧⌘F", not "⌘⇧F". Non-Mac keeps the conventional
// Ctrl+Alt+Shift order (Mod and literal Ctrl both render "Ctrl" there,
// collapsed to one token when a binding carries both).
const modifierTokens = (parsed: ParsedShortcut): string[] => {
  const tokens: string[] = [];
  if (isMac) {
    if (parsed.ctrl) tokens.push("⌃");
    if (parsed.alt) tokens.push("⌥");
    if (parsed.shift) tokens.push("⇧");
    if (parsed.mod) tokens.push("⌘");
  } else {
    if (parsed.mod || parsed.ctrl) tokens.push("Ctrl");
    if (parsed.alt) tokens.push("Alt");
    if (parsed.shift) tokens.push("Shift");
  }
  return tokens;
};

/**
 * Render a shortcut as the human-facing string that goes inside <kbd>.
 * "Mod+K" → "⌘K" on Mac, "Ctrl+K" elsewhere.
 */
export const formatShortcutForDisplay = (shortcut: string): string => {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return shortcut;
  const parts = modifierTokens(parsed);
  parts.push(KEY_DISPLAY[parsed.key] ?? parsed.key.toUpperCase());
  return isMac ? parts.join("") : parts.join("+");
};

/**
 * Split a shortcut into its individual key tokens so the palette can
 * render one <kbd> chip per token (matches the design files).
 */
export const shortcutTokens = (shortcut: string): string[] => {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return [shortcut];
  const tokens = modifierTokens(parsed);
  tokens.push(KEY_DISPLAY[parsed.key] ?? parsed.key.toUpperCase());
  return tokens;
};
