import { afterEach, describe, expect, it } from "vitest";
import { describeIpcError, ipcErrorText, isNotFoundError } from "~/lib/errors";
import { MESSAGES } from "./backend";
import { setLanguage, tr } from "./index";

afterEach(() => setLanguage("en"));

describe("a message from Rust", () => {
  it("is translated where it is shown, with its values", async () => {
    const said = 'There is no branch named "a {b} $& c".';
    expect(describeIpcError(said)).toBe(said);
    await setLanguage("cs");
    expect(describeIpcError(said)).toBe("Větev „a {b} $& c“ neexistuje.");
    expect(ipcErrorText(said)).toBe(said);
  });

  it("is translated inside of another one", async () => {
    await setLanguage("cs");
    expect(describeIpcError("could not unpack @preview/x:1.0.0: it is too large")).toBe(
      "Balíček @preview/x:1.0.0 se nepodařilo rozbalit: je příliš velký",
    );
  });

  it("is translated when it says what is wrong with a snippet", async () => {
    await setLanguage("cs");
    expect(describeIpcError('"Theorem": the trigger cannot contain spaces.')).not.toContain("cannot");
    expect(describeIpcError("Snippet 2: the trigger cannot contain spaces.")).toMatch(/^Snippet 2: [^{]+\.$/);
  });

  it("stays as it is when nobody translated it", async () => {
    await setLanguage("cs");
    const os = "The system cannot find the file specified. (os error 2)";
    expect(describeIpcError(os)).toBe(os);
    expect(describeIpcError(`io error: ${os}`)).toBe(`Chyba při práci se soubory: ${os}`);
    expect(isNotFoundError(`io error: ${os}`)).toBe(true);
  });

  // "{name} already exists" fits other messages as well.
  it("is taken for itself and not for a similar one", async () => {
    await setLanguage("cs");
    const wrong = MESSAGES.filter((message) => {
      const values = Object.fromEntries([...message.matchAll(/\{(\w+)\}/g)].map((m, i) => [m[1], `v${i}`]));
      const said = message.replace(/\{(\w+)\}/g, (_, name: string) => values[name]);
      return describeIpcError(said) !== tr(message, values);
    });
    expect(wrong).toEqual([]);
  });
});
