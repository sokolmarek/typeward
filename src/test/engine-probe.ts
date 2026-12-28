import type { EngineProbe } from "~/ipc";

/**
 * What a computer with these tools reports. A version of null stands for a tool
 * that is there but does not run.
 */
export function computerWith(
  tools: Record<string, string | null>,
  tectonicBundled = true,
): EngineProbe {
  return {
    engines: ["pdflatex", "xelatex", "lualatex", "latexmk", "tectonic", "typst", "pandoc"].map(
      (name) => ({
        name,
        path: null,
        version: tools[name] ? `${name} ${tools[name]}` : null,
        installed: name in tools,
      }),
    ),
    anyLatexAvailable: ["pdflatex", "xelatex", "lualatex"].some((name) => name in tools),
    tectonicBundled,
  };
}
