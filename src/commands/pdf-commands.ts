import { msg } from "~/i18n";

/** Titles of the commands the PDF viewer registers while it is on screen. */
export const PDF_COMMANDS = {
  "pdf.find": msg("Find in PDF"),
  "pdf.outline": msg("Toggle PDF outline"),
  "pdf.back": msg("Go back in PDF"),
  "pdf.nextPage": msg("Next PDF page"),
  "pdf.previousPage": msg("Previous PDF page"),
  "pdf.zoomIn": msg("Zoom in on PDF"),
  "pdf.zoomOut": msg("Zoom out of PDF"),
  "pdf.fitWidth": msg("Fit PDF to width"),
  "pdf.fitPage": msg("Fit PDF to page"),
} as const;
