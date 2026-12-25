// Replaces the whole document of the file editor (CodeMirror) with `text`.
//
// Do not use `locator.fill()` on the editor. It selects the content with a DOM range
// and sends the text right away, but CodeMirror learns of a DOM selection only from
// the `selectionchange` event, which the browser dispatches later. When the text
// arrives first (a busy CI runner, most often on the editor's first focus), CodeMirror
// still holds its old cursor, reads the browser's replacement as an edit of the first
// line and keeps the line breaks after it: "first\n" becomes "draft\n", not "draft".
// Announcing the selection before typing makes the order certain.
export async function fillEditor(editor, text) {
  await editor.selectText();
  await editor.evaluate((node) =>
    node.ownerDocument.dispatchEvent(new Event("selectionchange")),
  );
  if (text) await editor.page().keyboard.insertText(text);
  else await editor.page().keyboard.press("Delete");
}
