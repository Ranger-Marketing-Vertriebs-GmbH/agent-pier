// A chat message for the open conversation over the session's own server, when AgentPier
// cannot read the terminal's prompt box (chat/chat-delivery-direct.js). The terminal UI
// keeps the agent and model the user picked to itself until it sends a prompt, and sends
// them along; this does the same with what the screen shows, so the message never runs
// as another agent (Build instead of Plan).

import { shownTitle } from "../clis/opencode/tui.js";

// More conversations of one name than this are not told apart.
const MAX_NAMESAKES = 200;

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
 * Whether the terminal showing `shown` can only show the session `info`. The server does
 * not hear of every switch between conversations; the terminal's title does.
 */
async function provenOpen(client, info, shown, call) {
  const { title } = info;
  if (!title || !shown || shownTitle(title) !== shown) return false;
  const query = new URLSearchParams({ search: title.slice(0, 36), limit: MAX_NAMESAKES });
  const { data } = await client.get(`/api/session?${query}`, call);
  const same = data.filter((other) => other.title && shownTitle(other.title) === shown);
  return data.length < MAX_NAMESAKES && same.length === 1 && same[0].id === info.id;
}

/** Whether the server took the prompt `id` before: delivered, or waiting to be. */
async function taken(client, session, id, call) {
  const { data } = await client.get(`${session}/inbox`, call);
  if (data.some((item) => item.id === id)) return true;
  try {
    await client.get(`${session}/message/${id}`, call);
    return true;
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

/**
 * Sends the prompt `{ id, text, files }` to the session `sessionID` of the folder
 * `directory` as the agent and model of `shown` (tui.shownPrompt), which must prove by its
 * title that the terminal shows this session. Resolves `{ taken: false }` when nothing was
 * sent, so the terminal can still take it; rejects when OpenCode may have it. `isOpen()`
 * says whether the launch still follows the session. With `again` an earlier call may have
 * sent it: the server is asked first, and nothing changes when it has the prompt, which it
 * takes once per `id` anyway. With `ask` it is only asked.
 */
export async function sendChatPrompt(options) {
  const { client, target, shown, prompt, call, again, ask } = options;
  const { sessionID, directory, isOpen } = target;
  const session = `/api/session/${sessionID}`;
  const folder = new URLSearchParams({ "location[directory]": directory });
  const refused = { taken: false };
  if (again && (await taken(client, session, prompt.id, call))) return { taken: true };
  if (ask) return refused;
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
    if (!agent || !model) return refused;
    if (!(await provenOpen(client, info, shown.title, call)) || !isOpen()) return refused;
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
