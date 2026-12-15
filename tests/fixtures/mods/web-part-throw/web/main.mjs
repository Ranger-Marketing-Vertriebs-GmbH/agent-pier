// Replaces the chat input with one that throws on its very first render.
export function activate(api) {
  function ThrowingInput() {
    throw new Error("fixture input threw at once");
  }
  api.parts.replace("chat.composer", ThrowingInput, { version: 1 });
}
