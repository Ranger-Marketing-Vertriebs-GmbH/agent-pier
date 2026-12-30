// A chat message for the open conversation over the session's own server, when AgentPier
// cannot read the terminal's prompt box (chat/chat-delivery-direct.js). The terminal UI
// keeps the agent and model the user picked to itself until it sends a prompt, and sends
// them along; this does the same with what the screen shows, so the message never runs
// as another agent (Build instead of Plan).

/** The one agent the UI names `name` below its prompt box, or undefined. */
function shownAgent(agents, name) {
  const found = agents.filter(
    (agent) => agent.name === name && !agent.hidden && agent.mode !== "subagent",
  );
  return found.length === 1 ? found[0].id : undefined;
}

/** The one model the UI names `name` ("Model provider · variant"), or undefined. */
function shownModel(models, providers, name) {
  const found = [];
  for (const { providerID, id, name: model, variants = [], enabled } of models) {
    const provider = providers.find((entry) => entry.id === providerID)?.name;
    if (enabled === false || !provider) continue;
    const label = `${model} ${provider}`;
    if (name === label) found.push({ providerID, id });
    for (const variant of variants)
      if (name === `${label} · ${variant.id}`)
        found.push({ providerID, id, variant: variant.id });
  }
  return found.length === 1 ? found[0] : undefined;
}

const sameModel = (left, right) =>
  left?.providerID === right.providerID &&
  left.id === right.id &&
  (left.variant ?? "default") === (right.variant ?? "default");

/**
 * Sends the prompt `{ id, text, files }` to the session `sessionID` of the folder
 * `directory` as the agent and model of `shown` (tui.shownPrompt). Resolves `{ taken: false }` when nothing was sent,
 * so the terminal can still take it; rejects when OpenCode may have it. A further call
 * with the same `id` never sends it twice. `isOpen()` says whether the conversation is
 * still the open one.
 */
export async function sendChatPrompt({ client, target, shown, prompt, call }) {
  const { sessionID, directory, isOpen } = target;
  const session = `/api/session/${sessionID}`;
  const folder = new URLSearchParams({ "location[directory]": directory });
  const refused = { taken: false };
  try {
    const answers = await Promise.all(
      [
        session,
        ...["agent", "model", "provider"].map((list) => `/api/${list}?${folder}`),
      ].map((path) => client.get(path, call)),
    );
    const [info, agents, models, providers] = answers.map(({ data }) => data);
    const agent = shownAgent(agents, shown.agent);
    const model = shownModel(models, providers, shown.model);
    if (!agent || !model || !isOpen()) return refused;
    if (info.agent !== agent) await client.post(`${session}/agent`, { agent }, call);
    if (!sameModel(info.model, model))
      await client.post(`${session}/model`, { model }, call);
  } catch {
    return refused;
  }
  if (!isOpen()) return refused;
  try {
    await client.post(`${session}/prompt`, { ...prompt, delivery: "steer" }, call);
  } catch (error) {
    if (error.status >= 400 && error.status < 500) return refused;
    throw error;
  }
  return { taken: true };
}
