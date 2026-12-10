/**
 * Focuses the element a closed modal dialog returns to. Until its next style update
 * Safari still counts the page behind a closed modal as inert, and focus() skips
 * that update while a style sheet is loading (the CSS of a view loaded in the
 * background, view-preload.js), so the call did nothing and focus stayed on the
 * body. Reading a computed style brings the element up to date first.
 */
export function returnFocus(element, options) {
  if (!(element instanceof HTMLElement) || !element.isConnected) return;
  void getComputedStyle(element).display;
  element.focus(options);
}
