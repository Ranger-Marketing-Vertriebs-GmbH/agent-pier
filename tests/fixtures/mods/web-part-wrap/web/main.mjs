// Wraps the chat input: a row above the host's composer. It throws while the draft
// contains "wrapboom", to show that the original composer stays.
export function activate(api) {
  const { h } = api;
  function FixtureRow({ text, children }) {
    if (text.includes("wrapboom")) throw new Error("fixture wrapper crashed");
    return h("div", null, h("p", null, "Fixture row"), children);
  }
  api.parts.wrap("chat.composer", FixtureRow, { version: 1 });
}
