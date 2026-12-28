import { createSignal } from "solid-js";
import type { PdfSearch } from "~/components/pdf/pdf-search";
import type { ZoomMode } from "~/components/pdf/zoom";
import type { HighlightGeometry } from "~/lib/export-project";

/**
 * The PDF viewer of the main window, for controls that lie outside of it. Its
 * own toolbar gets the same as properties. Null while no viewer is mounted.
 */
export interface PdfControls {
  /** 1-based. */
  page: () => number;
  /** 0 without a document. */
  pages: () => number;
  setPage: (page: number) => void;
  /** 1 is 100 %. */
  scale: () => number;
  zoomMode: () => ZoomMode;
  setZoom: (mode: ZoomMode) => void;
  search: PdfSearch;
  /** With what is selected on the pages. */
  openSearch: () => void;
  closeSearch: () => void;
  hasOutline: () => boolean;
  outlineOpen: () => boolean;
  canGoBack: () => boolean;
  highlightGeometry: HighlightGeometry;
}

const [pdfControls, setPdfControls] = createSignal<PdfControls | null>(null);
export { pdfControls, setPdfControls };
