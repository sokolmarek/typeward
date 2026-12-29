import type { EditorLayout } from "~/stores/ui-store";

/** What the middle of the bar is for. The ends stay the same. */
export type Face = "find" | "tools" | "selection" | "keys" | "pdf" | "rest";

/** What the "Aa" button has opened. */
export type Tools = "symbols" | "format";

export interface Situation {
  view: EditorLayout;
  finding: boolean;
  tools: Tools | null;
  selecting: boolean;
  keyboard: boolean;
}

/** Text tools make no sense while only the PDF is on screen. */
export function barFace({ view, finding, tools, selecting, keyboard }: Situation): Face {
  if (finding) return "find";
  if (view === "preview") return "pdf";
  if (tools) return "tools";
  if (selecting) return "selection";
  return keyboard ? "keys" : "rest";
}

/** Whether the button left of Compile closes something, and the view switch waits. */
export const isWriting = (face: Face): boolean => face !== "rest" && face !== "pdf";
