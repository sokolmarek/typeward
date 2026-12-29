import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setLanguage } from "~/i18n";
import { SETTINGS, searchSettings } from "./settings-index";

describe("finding a setting in Czech", () => {
  beforeAll(() => setLanguage("cs"));
  afterAll(() => setLanguage("en"));

  it.each([
    ["písmo", "font-size"],
    ["pismo", "font-size"],
    ["velikost pis", "font-size"],
    ["font size", "font-size"],
    ["tmavy rezim", "theme"],
    ["dark mode", "theme"],
    ["slovnik", "dictionaries"],
    ["jazyk", "language"],
    ["language", "language"],
    ["zalamovat", "line-wrap"],
    ["kompilace", "compile"],
    ["cloud", "int-cloud"],
    ["napoveda", "documentation"],
    ["novinky", "whats-new"],
    ["ochrana osobnich udaju", "privacy-policy"],
    ["licence", "licenses"],
  ])("%s", (query, id) => {
    expect(searchSettings(query)[0]?.id).toBe(id);
  });

  it("shows the names in the language of the user", () => {
    expect(SETTINGS.theme.label).toBe("Motiv");
    expect(searchSettings("theme")[0].label).toBe("Motiv");
  });
});
