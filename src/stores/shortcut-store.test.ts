import { beforeEach, describe, expect, it } from "vitest";
import {
  assignShortcut,
  setShortcutOverrides,
  shortcutOverrides,
  validOverrides,
} from "./shortcut-store";

const bold = { id: "format.bold", shortcut: "Mod+B" };
const heading = { id: "format.heading" };

beforeEach(() => {
  setShortcutOverrides({});
});

describe("choosing a shortcut", () => {
  it("takes the keys from the command that had them", () => {
    assignShortcut(heading, "Mod+B", [bold.id]);
    expect(shortcutOverrides()).toEqual({ "format.heading": "Mod+B", "format.bold": "" });
  });

  it("stores nothing for the one a command comes with", () => {
    assignShortcut(bold, "F9");
    assignShortcut(bold, "Mod+B");
    assignShortcut(heading, "F9");
    assignShortcut(heading, "");
    expect(shortcutOverrides()).toEqual({});
  });

  it("can leave a command without any", () => {
    assignShortcut(bold, "");
    expect(shortcutOverrides()).toEqual({ "format.bold": "" });
  });
});

describe("shortcuts from the settings file", () => {
  it("keeps the ones that work and drops the rest", () => {
    expect(
      validOverrides({
        "format.bold": "shift+mod+b",
        "latex.draftChapter": "F9",
        "typst.compile": "Mod+Shift+Enter",
        "core.save": "",
        "format.italic": "I",
        "format.list": "Mod+",
        "format.quote": 7,
        "a b": "Mod+J",
      }),
    ).toEqual({
      "format.bold": "Mod+Shift+B",
      "latex.draftChapter": "F9",
      "latex.compile": "Mod+Shift+Enter",
      "core.save": "",
    });
  });

  it("is empty for anything that is not a table", () => {
    for (const raw of [undefined, null, "Mod+B", ["Mod+B"], 3]) {
      expect(validOverrides(raw)).toEqual({});
    }
  });
});
