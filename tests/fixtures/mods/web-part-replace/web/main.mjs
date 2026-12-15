// Replaces the chat input: its own textarea and a send button outside the host's form.
export function activate(api) {
  const { h } = api;
  function FixtureInput({ text, setText, canType, canSend, send }) {
    return h(
      "div",
      null,
      h("textarea", {
        "aria-label": "Fixture input",
        value: text,
        disabled: !canType,
        onChange: (event) => setText(event.target.value),
      }),
      h(
        "button",
        { type: "button", disabled: !canSend, onClick: () => send() },
        "Fixture send",
      ),
    );
  }
  api.parts.replace("chat.composer", FixtureInput, { version: 1 });
}
