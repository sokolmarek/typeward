/**
 * Whether the editor is what the user sees. A project stays open behind Settings
 * and the library, where nothing would answer a command about its panes.
 */
export const editorOnScreen = (): boolean =>
  document.querySelector("[data-editor-shell]") !== null;
