import { afterEach, describe, expect, it } from "vitest";
import { describeIpcError, ipcErrorText, isNotFoundError } from "~/lib/errors";
import { setLanguage } from "./index";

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

  it("stays as it is when nobody translated it", async () => {
    await setLanguage("cs");
    const os = "io error: The system cannot find the file specified. (os error 2)";
    expect(describeIpcError(os)).toBe(os);
    expect(isNotFoundError(os)).toBe(true);
  });
});
