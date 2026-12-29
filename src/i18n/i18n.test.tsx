import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { systemLanguage } from "./languages";
import { language, msg, rich, setLanguage, t, tn, tr, verbatim } from "./index";

afterEach(async () => {
  cleanup();
  await setLanguage("en");
});

describe("the language of the interface", () => {
  it("is the first one of the system that there is", () => {
    expect(systemLanguage(["cs-CZ", "en-US"])).toBe("cs");
    expect(systemLanguage(["ja-JP", "cs", "en"])).toBe("cs");
    expect(systemLanguage(["ja-JP"])).toBe("en");
  });

  it("changes what is on screen without a restart", async () => {
    render(() => (
      <p title={t("Cancel")}>
        {rich("Renaming <a>{label}</a>", { a: (text) => <b>{text}</b> }, { label: "<b>$&" })}
      </p>
    ));
    expect(screen.getByTitle("Cancel").innerHTML).toBe("Renaming <b>&lt;b&gt;$&amp;</b>");
    await setLanguage("cs");
    expect(screen.getByTitle("Zrušit").textContent).toBe("Přejmenování návěští <b>$&");
    expect(document.documentElement.lang).toBe("cs");
  });

  it("takes the form that goes with the number", async () => {
    const files = (n: number) => tn(n, "in {n} file", "in {n} files");
    expect([1, 2, 1234].map(files)).toEqual(["in 1 file", "in 2 files", "in 1,234 files"]);
    await setLanguage("cs");
    expect([1, 2, 5, 1234].map(files)).toEqual([
      "v 1 souboru",
      "ve 2 souborech",
      "v 5 souborech",
      "v 1\u00a0234 souborech",
    ]);
  });

  it("stays English where a text has no translation, and hides the note", async () => {
    await setLanguage("cs");
    expect(language()).toBe("cs");
    // @ts-expect-error A text that is only known when the app runs has no catalog entry.
    expect(t("Never " + "translated")).toBe("Never translated");
    expect(t("Open##a file that is open")).toBe("Open");
    // @ts-expect-error The value is missing.
    expect(t("Saved {name}")).toBe("Uloženo: {name}");
  });

  it("leaves a name that somebody chose as it is", async () => {
    await setLanguage("cs");
    expect(tr(msg("Table"))).toBe("Tabulka");
    for (const name of ["Table", "C## notes", "a#", "{n}"]) expect(tr(verbatim(name))).toBe(name);
  });
});
