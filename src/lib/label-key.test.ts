import { describe, expect, it } from "vitest";
import { labelKeyAtCursor } from "./label-key";

/** Key resolved with the cursor at the `|` marker. */
function at(src: string): string | null {
  const pos = src.indexOf("|");
  return labelKeyAtCursor(src.replace("|", ""), pos);
}

describe("labelKeyAtCursor", () => {
  it("reads the key inside a \\label", () => {
    expect(at("\\label{fig:a|}")).toBe("fig:a");
  });

  it("reads the key inside ref-family commands", () => {
    expect(at("\\ref{sec:in|tro}")).toBe("sec:intro");
    expect(at("\\eqref{eq:eu|ler}")).toBe("eq:euler");
    expect(at("\\cref{fig:pl|ot}")).toBe("fig:plot");
  });

  it("reads every place a rename would change", () => {
    expect(at("\\hyperref[sec:in|tro]{the introduction}")).toBe("sec:intro");
    expect(at("\\hyperref[|sec:intro]{x}")).toBe("sec:intro");
    expect(at("\\hyperref[sec:intro]{the int|roduction}")).toBeNull();
    expect(at("\\hyperref[sec:in|tro")).toBeNull();
    expect(at("\\zcref[S]{sec:a,sec:|b}")).toBe("sec:b");
    expect(at("\\subref*{fig:|a}")).toBe("fig:a");
    expect(at("\\crefrange{eq:|a}{eq:b}")).toBe("eq:a");
    expect(at("\\cpagerefrange{eq:a}{eq:|b}")).toBe("eq:b");
    expect(at("\\ref{eq:a}{gro|up}")).toBeNull();
  });

  it("picks the comma segment under the cursor", () => {
    expect(at("\\cref{a,mid|dle,b}")).toBe("middle");
    expect(at("\\cref{fir|st,b}")).toBe("first");
  });

  it("returns null off a label/ref command", () => {
    expect(at("plain te|xt")).toBeNull();
    expect(at("\\cite{k|ey}")).toBeNull(); // cite is a different namespace
    expect(at("\\section{ti|tle}")).toBeNull();
  });

  it("returns null after the closing brace", () => {
    expect(at("\\label{a}|")).toBeNull();
  });
});
