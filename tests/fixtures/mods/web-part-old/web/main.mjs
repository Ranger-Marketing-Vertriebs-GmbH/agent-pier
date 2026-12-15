// Written for a version of the part this AgentPier does not offer.
export function activate(api) {
  const { h } = api;
  function NewerInput() {
    return h("textarea", { "aria-label": "Old fixture input" });
  }
  api.parts.replace("chat.composer", NewerInput, { version: 2 });
}
