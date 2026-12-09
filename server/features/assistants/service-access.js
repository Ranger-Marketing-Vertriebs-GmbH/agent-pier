// Access to the service door for agents: the Gateway (`model:gateway`) and each Hermes
// agent (`model:agent:<id>`) reach Telegram, Deepgram and Brave through the GitHub
// broker's `/svc/<service>` routes with their model-door access token. ServiceAccess
// writes only a holder's `services` grants (`t-<botId>`, `deepgram`, `brave`) and keeps
// its `models`, as ModelAccess keeps its `services`. Sessions and the Craft builder never
// get a service grant.
import { createServiceDoor } from "../github-broker/service-door.js";
import { GATEWAY_HOLDER, grantLists, issueGrants } from "../providers/model-access.js";

export const telegramService = (botId) => `t-${botId}`;
export const DEEPGRAM_SERVICE = "deepgram";
export const BRAVE_SERVICE = "brave";

const AGENT = "model:agent:";
const doorUrl = (port, service) => `http://127.0.0.1:${port}/svc/${service}`;
const TELEGRAM = /^t-\d+$/;
const BOT_TOKEN = /^(\d+):/;

// Which credential names belong to a group that one apply sets as a whole.
const groups = {
  bot: (name) => TELEGRAM.test(name) || name === DEEPGRAM_SERVICE,
  search: (name) => name === BRAVE_SERVICE,
};

function requireServiceHolder(holder) {
  const name = String(holder);
  if (name !== GATEWAY_HOLDER && !name.startsWith(AGENT))
    throw Error("Only the Gateway and agent holders get service grants.");
}

// Every string value of a compiled configuration, at any depth.
function* strings(value) {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* strings(item);
  else if (value && typeof value === "object")
    for (const item of Object.values(value)) yield* strings(item);
}

/**
 * The holder's service door (ServiceAccess.door), or null without one. Never throws: a
 * door that cannot be issued (its token not written) is an absent door, which leaves
 * bots and the Brave key in the vault out.
 */
export function serviceDoor(serviceAccess, holder) {
  try {
    return serviceAccess?.door(holder) ?? null;
  } catch {
    // door() throws only while the holder has no token and issuing one fails; a Gateway
    // running a door bot was compiled with that token, so no running bot is dropped.
    return null;
  }
}

export class ServiceAccess {
  #broker;
  #accessTokens;

  constructor({ broker, keys, accessTokens, forwarderSocket, log = console }) {
    this.#broker = broker;
    this.#accessTokens = accessTokens;
    const routes = {
      resolve: (token) => accessTokens.resolve(token),
      target: (name) => keys.target(name),
    };
    broker.useServiceDoor(createServiceDoor({ routes, forwarderSocket, log }));
  }

  /** Whether the broker listens, so door URLs lead somewhere. */
  get available() {
    return this.#broker.port != null;
  }

  /**
   * `{ token, url(service) }` of the holder's door, null while the broker does not
   * listen. A holder without a token gets one with `{ models: [] }`; no grant changes.
   */
  door(holder) {
    requireServiceHolder(holder);
    if (!this.available) return null;
    const port = this.#broker.port;
    const token =
      this.#accessTokens.token(holder) ?? this.#broker.issueToken(holder, { models: [] });
    return { token, url: (service) => doorUrl(port, service) };
  }

  /**
   * Replaces the holder's services of `group` ("bot": `t-<id>` and `deepgram`;
   * "search": `brave`) with `names`; its other services and models stay. A holder
   * without a token is left alone.
   */
  grantGroup(holder, group, names) {
    requireServiceHolder(holder);
    const inGroup = groups[group];
    if (!inGroup) throw Error(`Unknown service group ${group}.`);
    if (names.some((name) => !inGroup(name)))
      throw Error(`A name outside the service group ${group}.`);
    const { services } = grantLists(this.#accessTokens, holder);
    this.#grant(holder, [...services.filter((name) => !inGroup(name)), ...names]);
  }

  /**
   * Sets the holder's services to exactly the door values in `compiled`: a bot token
   * `<digits>:<the holder's token>` grants `t-<digits>`, a value that is the Deepgram or
   * Brave door URL or starts with it and a slash grants that service. A holder without a
   * token is left alone.
   */
  grantCompiled(holder, compiled) {
    requireServiceHolder(holder);
    const token = this.#accessTokens.token(holder);
    if (token === null) return;
    // Without a listening broker no door URL can have been compiled.
    const port = this.#broker.port;
    const at = (service) => (port == null ? null : doorUrl(port, service));
    const prefixes = [DEEPGRAM_SERVICE, BRAVE_SERVICE].map((s) => [s, at(s)]);
    const services = [];
    for (const value of strings(compiled)) {
      const bot = BOT_TOKEN.exec(value);
      if (bot && value.slice(bot[0].length) === token) {
        services.push(telegramService(bot[1]));
        continue;
      }
      for (const [service, url] of prefixes)
        if (url && (value === url || value.startsWith(`${url}/`))) services.push(service);
    }
    this.#grant(holder, services);
  }

  #grant(holder, services) {
    if (this.#accessTokens.token(holder) === null) return;
    const { models } = grantLists(this.#accessTokens, holder);
    issueGrants(this.#broker, holder, { models, services });
  }
}
