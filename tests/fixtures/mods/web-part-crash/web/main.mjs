// Replaces the chat input with one that throws while the draft contains "boom".
export function activate(api) {
  const { h } = api;
  function CrashingInput({ text, setText }) {
    if (text.includes("boom")) throw new Error("fixture input crashed");
    return h("textarea", {
      "aria-label": "Crash fixture input",
      value: text,
      onChange: (event) => setText(event.target.value),
    });
  }
  api.parts.replace("chat.composer", CrashingInput, { version: 1 });
}
