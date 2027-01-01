// The model control of an OpenCode session. Its models come from the session's own
// server, and a choice is the `session.model` command of the launch
// (requests/opencode-events.js): nothing is read from the terminal.
import { createHash, randomUUID } from "node:crypto";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { openCodeClient } from "../clis/opencode/server-client.js";

const READ_TIMEOUT_MS = 5000;
const MAX_QUERY = 80;
const MAX_ID = 300;
const MAX_NAME = 200;
const MAX_VARIANTS = 20;

/** `provider/model`, with OpenCode's own `#variant` behind it. */
const label = ({ providerID, id, variant }) =>
  `${providerID}/${id}${variant ? `#${variant}` : ""}`;
const isId = (value) =>
  typeof value === "string" && value !== "" && value.length <= MAX_ID;
/** A model of the server's answers as texts for the browser, or null when it is none. */
const modelOf = ({ providerID, id, name, variant } = {}) =>
  isId(providerID) && isId(id)
    ? {
        providerID,
        id,
        name: typeof name === "string" ? name.slice(0, MAX_NAME) : "",
        // The server names the model without a variant "default" too.
        ...(isId(variant) && variant !== "default" && { variant }),
      }
    : null;
/**
 * A listed model on its own and with each of its variants (reasoning levels); those over
 * the limit are `hidden` and shown only while in use.
 */
function choicesOf(listed) {
  const model = modelOf(listed);
  if (!model) return [];
  const variants = Array.isArray(listed.variants) ? listed.variants : [];
  const named = variants
    .map((variant) => modelOf({ ...listed, variant: variant?.id }))
    .filter((choice) => choice.variant)
    .map((choice, index) => ({ ...choice, hidden: index >= MAX_VARIANTS }));
  return [model, ...named];
}
const changed = () => problem(serverMessages.models.pickerChangedReopen, 409);

/**
 * `bindings.resolve(session)` names the OpenCode session, `serverState(id)` where its
 * server answers, `commands` is NativeCommands.
 */
export class OpenCodeModels {
  constructor({ bindings, serverState, commands }) {
    Object.assign(this, { bindings, serverState, commands });
    // Per AgentPier session: the open picker, and the model shown last.
    this.pickers = new Map();
    this.known = new Map();
  }
  /** The server of a running session and its OpenCode session id, or null. */
  async server(session, timeoutMs = READ_TIMEOUT_MS) {
    if (session.status !== "running") return null;
    const state = this.serverState(session.id);
    const id = state && (await this.bindings.resolve(session))?.id;
    if (!id) return null;
    const client = openCodeClient(state);
    const signal = AbortSignal.timeout(timeoutMs);
    const folder = `location%5Bdirectory%5D=${encodeURIComponent(session.cwd)}`;
    return {
      /**
       * The session's model; without a choice of its own the default one (`isDefault`),
       * which is another while OpenCode still loads its models.
       */
      async current() {
        const { data } = await client.get(`/api/session/${id}`, { signal });
        const own = modelOf(data?.model ?? undefined);
        if (own) return { model: label(own), isDefault: false };
        const answer = await client.get(`/api/model/default?${folder}`, { signal });
        const fallback = modelOf(answer.data ?? undefined);
        return fallback && { model: label(fallback), isDefault: true };
      },
      async models() {
        const { data } = await client.get(`/api/model?${folder}`, { signal });
        return data
          .filter((model) => model && model.enabled !== false)
          .flatMap(choicesOf);
      },
    };
  }
  /** The state the model control shows, the model read now where the server answers. */
  async state(session, { timeoutMs } = {}) {
    const id = session.id;
    let live = null;
    try {
      live = await (await this.server(session, timeoutMs))?.current();
    } catch {
      // Gone or not answering yet: the model shown last stays.
    }
    if (live) this.known.set(id, live);
    if (session.status !== "running") this.pickers.delete(id);
    const { model: currentModel = null, isDefault = false } =
      live || this.known.get(id) || {};
    const picker = this.pickers.get(id);
    return {
      currentModel,
      currentSource: live ? "cli" : currentModel ? "confirmed" : null,
      isDefault,
      picker: picker ? this.menu(picker, currentModel) : null,
      pending: Boolean(picker),
      notice: null,
    };
  }
  menu({ token, models, query }, currentModel) {
    const wanted = query.toLowerCase();
    const options = models
      .filter((model) => !model.hidden || label(model) === currentModel)
      .filter((model) => `${label(model)} ${model.name}`.toLowerCase().includes(wanted))
      .map((model) => ({
        id: label(model),
        label: [model.name || model.id, model.variant].filter(Boolean).join(" · "),
        description: label(model),
        current: label(model) === currentModel,
      }));
    return {
      token,
      // The control shows its own title.
      title: "",
      kind: "model",
      options,
      selected: options.find((option) => option.current)?.id ?? null,
      searchable: true,
    };
  }
  show(session, models, query = "") {
    const token = createHash("sha256").update(randomUUID()).digest("hex").slice(0, 32);
    this.pickers.set(session.id, { token, models, query });
    return this.state(session);
  }
  async open(session) {
    let models;
    try {
      models = await (await this.server(session))?.models();
    } catch {
      models = null;
    }
    if (!models) throw problem(serverMessages.models.modelServerUnavailable, 409);
    return this.show(session, models);
  }
  picker(session, token) {
    const picker = this.pickers.get(session.id);
    if (!picker || picker.token !== token) throw changed();
    return picker;
  }
  search(session, { token, query } = {}) {
    const { models } = this.picker(session, token);
    if (typeof query !== "string" || query.length > MAX_QUERY || /\p{Cc}/u.test(query))
      throw problem(serverMessages.models.invalidSearch);
    return this.show(session, models, query);
  }
  async select(session, { token, optionId } = {}) {
    const { models } = this.picker(session, token);
    const model = models.find((item) => label(item) === optionId);
    if (!model) throw problem(serverMessages.models.invalidSelection);
    let result;
    try {
      result = await this.commands.send(session.id, {
        name: "session.model",
        params: {
          providerID: model.providerID,
          id: model.id,
          ...(model.variant && { variant: model.variant }),
        },
      });
    } catch {
      result = null;
    }
    if (!result?.ok) throw problem(serverMessages.models.modelSwitchFailed, 409);
    this.pickers.delete(session.id);
    return this.state(session);
  }
  cancel(session, { token } = {}) {
    this.picker(session, token);
    this.pickers.delete(session.id);
    return this.state(session);
  }
  remove(id) {
    this.pickers.delete(id);
    this.known.delete(id);
  }
}
