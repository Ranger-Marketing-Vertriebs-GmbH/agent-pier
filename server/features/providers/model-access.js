// Access to the model door for the things that call a provider: a session, the Craft
// builder, the shared agent Gateway and each agent are `model:` holders of the GitHub
// broker, each with its own access token and the credential names (`c-<id>`, `a-<id>`)
// it may use. Only a key the vault holds (a marker) goes through the door; a key that is still
// a file, file mode and vendor keys answer null and keep today's direct path.
import { createModelDoor } from "../github-broker/model-door.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { markerRefs } from "../ssh/vault-record-set.js";
import {
  accountSlots,
  credentialName,
  doorUrl,
  parseCredentialName,
} from "./model-key-slots.js";

export const GATEWAY_HOLDER = "model:gateway";
export const sessionHolder = (id) => `model:session:${id}`;
export const craftHolder = (key) => `model:craft:${key}`;
export const agentHolder = (agentId) => `model:agent:${agentId}`;

// The placeholder credential of a check (checkProvider): no access token is ever it.
const CHECK_TOKEN = "model-door-check";
const SESSION = "model:session:";
const AGENT = "model:agent:";

/**
 * Which holders a server start keeps: every non-model holder and the Gateway's; a
 * session's or agent's while it still exists (every agent holder when the agent store
 * could not be read, `agentIds` null); never a Craft builder's.
 */
export function keepModelHolders({ sessionIds, agentIds }) {
  return (holder) => {
    const name = String(holder);
    if (!name.startsWith("model:")) return true;
    if (name === GATEWAY_HOLDER) return true;
    if (name.startsWith(SESSION)) return sessionIds.has(name.slice(SESSION.length));
    if (name.startsWith(AGENT))
      return agentIds === null || agentIds.has(name.slice(AGENT.length));
    return false;
  };
}

const sortedUnique = (names) => [...new Set(names)].sort();
const list = (value) => (Array.isArray(value) ? value : []);

/**
 * A holder's grants as `{ models, services }` lists (empty when it has no token), for a
 * writer that replaces one list and keeps the other.
 */
export function grantLists(accessTokens, holder) {
  const grants = accessTokens.resolve(accessTokens.token(holder))?.grants;
  return { models: list(grants?.models), services: list(grants?.services) };
}

/**
 * The holder's token with `{ models }`, plus `services` when there are any (sorted,
 * unique): a holder without a service keeps its old shape, and equal grants write
 * nothing, so the token and `access.json` stay as they are.
 */
export function issueGrants(broker, holder, { models, services }) {
  const grants = { models: sortedUnique(models) };
  if (services.length) grants.services = sortedUnique(services);
  return broker.issueToken(holder, grants);
}

/**
 * The refusal of a launch whose key is a marker but gets no door: in vault mode the
 * broker does not run (a restart helps); otherwise the key is only in a vault this
 * instance does not use (a vault-mode backup restored, the vault removed) and must be
 * entered again.
 */
export const markerRefusal = (vaultMode) =>
  vaultMode
    ? problem(serverMessages.providers.modelAccessUnavailable, 503)
    : problem(serverMessages.providers.providerKeyNoLongerAvailable, 409);

/**
 * Whether a provider connection other than `name` names `ref`. A vault record carries
 * no owner, so a marker could name another credential's record of the same origin
 * (AGENTPIER-537). Connection key files are written only by the server, while an
 * account's sits in a folder its sessions may write: a record a connection names is
 * that connection's, and neither an account nor another connection uses it. Only the
 * connections' key files are read; two accounts naming one record are not told apart
 * (ADR 0013, Limits). A key file that cannot be read names nothing.
 */
export function namedByConnection(keys, name, ref) {
  const own = parseCredentialName(name);
  const source = keys.sources.connection;
  if (!source) return false;
  for (const id of source.ids()) {
    if (own?.type === "connection" && id === own.id) continue;
    let secret = null;
    try {
      secret = source.secret(id);
    } catch {}
    if (markerRefs(secret).includes(ref)) return true;
  }
  return false;
}

/**
 * The model door's lookup over `keys` (ModelKeyVault.target): a record another
 * connection names reads as "missing" (namedByConnection).
 */
export const doorTarget = (keys) => async (name, slot) => {
  const found = await keys.target(name, slot);
  return found?.ref && namedByConnection(keys, name, found.ref) ? "missing" : found;
};

export class ModelAccess {
  #broker;
  #keys;
  #accessTokens;

  constructor({ broker, keys, accessTokens, forwarderSocket, log = console }) {
    this.#broker = broker;
    this.#keys = keys;
    this.#accessTokens = accessTokens;
    const routes = {
      resolve: (token) => accessTokens.resolve(token),
      target: doorTarget(keys),
    };
    broker.useModelDoor(createModelDoor({ routes, forwarderSocket, log }));
  }

  /** Whether the broker listens, so door URLs lead somewhere. */
  get available() {
    return this.#broker.port != null;
  }

  // The name when the credential's key is a marker, in vault mode. A key file that
  // cannot be read fails the launch with a message that names no file.
  #marked(name) {
    if (!this.#keys.vaultMode) return null;
    let refs;
    try {
      refs = this.#keys.refs(name);
    } catch {
      throw problem(serverMessages.providers.providerKeyUnreadable, 500);
    }
    return refs ? name : null;
  }

  /**
   * The credential name an account launches with: its connection's for a
   * connection-backed account, its own for a catalog-provider key; null for a key that
   * is a file, in file mode, and for vendor keys.
   */
  nameFor(account) {
    const connectionId = account?.internal?.connectionId;
    if (connectionId) return this.connectionName(connectionId);
    if (typeof account?.id !== "string" || !accountSlots(account).length) return null;
    return this.#marked(credentialName("account", account.id));
  }

  /** `c-<id>`, or null when the connection's key is not a marker. */
  connectionName(connectionId) {
    return this.#marked(credentialName("connection", connectionId));
  }

  #requireAvailable() {
    if (!this.available)
      throw problem(serverMessages.providers.modelAccessUnavailable, 503);
  }

  /**
   * `{ port, token, name }` for a launch with `account`: `holder` is granted exactly its
   * credential. Null when the account's key does not go through the door.
   */
  launchDoor(account, holder) {
    const name = this.nameFor(account);
    if (!name) return null;
    this.#requireAvailable();
    const token = this.grantExactly(holder, [name]);
    return { port: this.#broker.port, token, name };
  }

  /** The holder's token, with `name` added to its models; its services stay. */
  allow(holder, name) {
    const { models } = grantLists(this.#accessTokens, holder);
    return this.grantExactly(holder, [...models, name]);
  }

  /**
   * The holder's token, its models exactly `names`; its services stay. Equal grants
   * write nothing.
   */
  grantExactly(holder, names) {
    const { services } = grantLists(this.#accessTokens, holder);
    return issueGrants(this.#broker, holder, { models: names, services });
  }

  /**
   * `{ token, url(slot, basePath) }` for an agent using the connection through the door,
   * the connection added to the holder's grants; null when its key is not a marker.
   */
  agentProvider(connectionId, holder) {
    const name = this.connectionName(connectionId);
    if (!name) return null;
    this.#requireAvailable();
    const token = this.allow(holder, name);
    const port = this.#broker.port;
    return { token, url: (slot, basePath) => doorUrl(port, name, slot, basePath) };
  }

  /**
   * `{ token, url(slot, basePath) }` for a check that compiles nothing (the apply or
   * compile that runs the model sets its grants): no holder is granted anything and the
   * token opens nothing. Null as agentProvider.
   */
  checkProvider(connectionId) {
    const name = this.connectionName(connectionId);
    if (!name) return null;
    this.#requireAvailable();
    const port = this.#broker.port;
    return {
      token: CHECK_TOKEN,
      url: (slot, basePath) => doorUrl(port, name, slot, basePath),
    };
  }

  /** Whether `holder` still has an access token. */
  issued(holder) {
    return this.#accessTokens.token(holder) !== null;
  }

  async revoke(holder) {
    await this.#broker.revoke(holder);
  }
}
