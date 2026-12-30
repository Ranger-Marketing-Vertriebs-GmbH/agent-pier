// What sandboxed sessions changed in their account's shared extensions. Every shared
// field can make a CLI run something (MCP commands, plugins, where plugins come from,
// skills, subagents with their tools), so none of it reaches the CLI's own profile or
// another account by itself: it is held in the account until the owner takes it over.
import { createHash } from "node:crypto";
import { cliDriver } from "../clis/drivers.js";
import { publicMcp } from "../extensions/mcp-config.js";
import {
  currentServer,
  isOldServer,
  nestedServers,
  withMcpEntry,
} from "../extensions/mcp-section.js";

const KINDS = {
  mcpServers: "mcp",
  mcp_servers: "mcp",
  mcp: "mcp",
  enabledPlugins: "plugin",
  plugins: "plugin",
  plugin: "plugin",
  "tui:plugin": "plugin",
  extraKnownMarketplaces: "marketplace",
  marketplaces: "marketplace",
  skills: "skill",
  agents: "subagent",
  agent: "subagent",
};
export const HELD_KINDS = [...new Set(Object.values(KINDS)), "setting"];
const NAME_LENGTH = 200;

const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
// A CLI may write an entry back with its keys in another order.
const sorted = (value) => {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isRecord(value)) return value;
  const keys = Object.keys(value).sort();
  return Object.fromEntries(keys.map((key) => [key, sorted(value[key])]));
};
const hash = (value) => sha256(JSON.stringify(sorted(value)) ?? "");

/**
 * The entries of the shared `values` (configuration.js `readShared`) by key: each name
 * of a map, each server of OpenCode 2's `mcp.servers`, each item of a list. An item is
 * its own name there, by hash: a plugin's options may hold a secret.
 */
function entriesOf(values) {
  const entries = new Map();
  const add = (parts, value, more = {}) => {
    const key = JSON.stringify(parts);
    const [field] = parts;
    entries.set(key, {
      key,
      field,
      name: parts.at(-1),
      value,
      hash: hash(value),
      ...more,
    });
  };
  for (const [field, section] of Object.entries(values)) {
    if (Array.isArray(section))
      for (const item of section)
        add([field, "[]", hash(item)], item, { item: true, name: itemName(item) });
    else if (!isRecord(section)) add([field], section);
    else {
      const servers = field === "mcp" ? nestedServers(section, "servers") : {};
      for (const [name, value] of Object.entries(section))
        if (value !== servers) add([field, name], value);
      for (const [name, value] of Object.entries(servers))
        add([field, "servers", name], value, { nested: true });
    }
  }
  return entries;
}
const itemName = (item) => {
  const name = Array.isArray(item) ? item[0] : item;
  return typeof name === "string" ? withoutSecrets(name) : "";
};
// A plugin or marketplace may be a URL with a login or a token in it.
const withoutSecrets = (text) =>
  text.replace(/\/\/[^/\s]*@/g, "//").replace(/[?#].*$/s, "");

const isList = (field, tool) =>
  cliDriver(tool).profileFiles.sharedLists.includes(field.replace(/^tui:/, ""));
const hasServerMap = (section) =>
  isRecord(section?.servers) && !isOldServer(section, "servers");

/**
 * The account's `values` without what has not the type the CLI or the shared profile
 * (`canonical`) has there: a list or text where a map belongs, a server that is no
 * object. Held or taken over, it would replace the whole shared section. `malformed`
 * names the sections, never an entry: a session could make up any number of those.
 * Where only the shared section has the wrong type, the account's stays, and `broken`
 * names it: nothing can be taken over into it.
 */
function wellFormed(values, canonical, tool) {
  const kept = {};
  const malformed = new Set();
  const broken = new Set();
  const objectsOnly = cliDriver(tool).profileFiles.sharedObjects;
  for (const [field, section] of Object.entries(values)) {
    const ours = canonical[field];
    const fits = isList(field, tool) ? Array.isArray : isRecord;
    if (ours !== undefined && hash(section) === hash(ours)) continue;
    if (!fits(section)) {
      malformed.add(field);
      continue;
    }
    if (ours !== undefined && !fits(ours)) broken.add(field);
    kept[field] = section;
    if (!objectsOnly.includes(field)) continue;
    const objects = (map, isServer = () => true) =>
      Object.fromEntries(
        Object.entries(map).filter(([name, value]) => {
          const usable = isRecord(value) || !isServer(name);
          if (!usable) malformed.add(field);
          return usable;
        }),
      );
    if (field !== "mcp") {
      kept[field] = objects(section);
      continue;
    }
    const { servers, ...others } = section;
    kept.mcp = objects(others, (name) => isOldServer(others, name));
    if (servers === undefined || hash(servers) === hash(ours?.servers)) continue;
    // A shared server of the old format that is named "servers" leaves no place for a map.
    if (!hasServerMap(section) || (isRecord(ours) && isOldServer(ours, "servers"))) {
      malformed.add("mcp.servers");
      continue;
    }
    kept.mcp.servers = objects(servers);
    if (ours?.servers !== undefined && !hasServerMap(ours)) broken.add("mcp.servers");
  }
  return { values: kept, malformed: [...malformed], broken };
}

/** The hash of each entry, as `profile.written` keeps what an account was given. */
export const entryHashes = (values) =>
  Object.fromEntries([...entriesOf(values)].map(([key, entry]) => [key, entry.hash]));

/**
 * What `account` last held in common with the shared profile. A profile written before
 * there was `written` has only `baseline` (synchronization.js), one hash per name or list.
 */
function lastWritten({ written, baseline = {} }, values) {
  if (written) return (entry) => written[entry.key];
  const plain = (value) => sha256(JSON.stringify(value));
  return ({ key, field, value, item, nested }) => {
    if (!item && !nested) {
      const last = baseline[key];
      return last === plain(value) ? hash(value) : last;
    }
    const whole = item ? [field] : [field, "servers"];
    const now = item ? values[field] : values[field]?.servers;
    return baseline[JSON.stringify(whole)] === plain(now) ? hash(value) : undefined;
  };
}

/**
 * Compares a sandboxed account's shared values with the shared profile's (`canonical`).
 * `held`: the entries the account alone added or changed. The account's files are to
 * hold the shared profile's entries and those: an entry both sides changed becomes the
 * shared one and is named in `conflicts`, as is a section of the wrong type
 * (`wellFormed`); one the account removed returns. `owned`: AgentPier's own MCP
 * entries, never the account's to change. A held entry is `blocked` while the shared
 * section it belongs to has the wrong type.
 */
export function compareProfiles({ account, canonical, profile = {}, owned, tool }) {
  const shared = entriesOf(canonical);
  const last = lastWritten(profile, account);
  const held = [];
  // OpenCode reads a server in both formats and prefers `mcp.servers`.
  const twinOf = (entry) => {
    const { field, name, nested } = entry;
    if (field !== "mcp" || kindOf(entry) !== "mcp") return undefined;
    const key = nested ? [field, name] : [field, "servers", name];
    const twin = shared.get(JSON.stringify(key));
    return twin && kindOf(twin) === "mcp" ? twin : undefined;
  };

  const { values, malformed: conflicts, broken } = wellFormed(account, canonical, tool);
  for (const entry of entriesOf(values).values()) {
    if (owned?.key === entry.field && owned.names.includes(entry.name)) continue;
    const ours = shared.get(entry.key);
    const before = last(entry);
    if (ours?.hash === entry.hash || before === entry.hash) continue;
    const twin = twinOf(entry);
    // Taken over, or the same server in the format that OpenCode passes over.
    if (twin && !entry.nested && hash(currentServer(entry.value)) === twin.hash) continue;
    if (ours && ours.hash !== before)
      conflicts.push([entry.field, entry.name].filter(Boolean).join("."));
    else
      held.push({
        ...entry,
        kind: kindOf(entry),
        replaces: Boolean(ours ?? twin),
        otherFormat: Boolean(twin),
        blocked:
          broken.has(entry.field) || Boolean(entry.nested && broken.has("mcp.servers")),
      });
  }
  return { held, conflicts };
}
// OpenCode's `mcp` holds settings beside its servers (a timeout).
const kindOf = ({ field, name, value, nested }) =>
  field === "mcp" && !nested && !isOldServer({ [name]: value }, name)
    ? "setting"
    : KINDS[field] || "setting";

/**
 * `values` with `entry` set or, in a list, appended. The entry is well-formed (see
 * above); a section of the wrong type counts as none.
 */
export function withEntry(values, { key, field, value, item, nested }) {
  const section = isRecord(values[field]) ? values[field] : undefined;
  const put = (map, name) =>
    Object.fromEntries([
      ...new Map(Object.entries(isRecord(map) ? map : {})).set(name, value),
    ]);
  const parts = JSON.parse(key);
  if (item) {
    const list = Array.isArray(values[field]) ? values[field] : [];
    return { ...values, [field]: [...list, value] };
  }
  if (!nested) return { ...values, [field]: put(section, parts[1]) };
  return { ...values, [field]: { ...section, servers: put(section?.servers, parts[2]) } };
}

/**
 * The shared `values` with the held `entry` taken over. A server the shared profile has
 * in OpenCode's other format is replaced, in the current one: beside it, the old format
 * would have no effect.
 */
export function withTakenOver(values, entry, tool) {
  if (!entry.otherFormat) return withEntry(values, entry);
  const server = entry.nested ? entry.value : currentServer(entry.value);
  return withMcpEntry(tool, values, entry.field, entry.name, server);
}

// "/a/./b" and "/a//b" are "/a/b"; macOS volumes usually ignore case.
const samePath = (text) => {
  const short = text.replace(/\/(?:\.?\/)+/g, "/");
  return process.platform === "darwin" ? short.toLowerCase() : short;
};

/**
 * Whether a text in `value` names something in one of the `folders`. A hint for the
 * owner, no check: there are more ways to write a path than it knows.
 */
const pointsInto = (value, folders) =>
  typeof value === "string"
    ? folders.some((folder) =>
        samePath(value)
          .split(samePath(folder))
          .slice(1)
          .some((rest) => !/^[\w.-]/.test(rest)),
      )
    : Boolean(value) &&
      typeof value === "object" &&
      Object.values(value).some((item) => pointsInto(item, folders));

/**
 * A held entry as the owner's browser gets it: what it is and what it runs, without
 * arguments, values or credentials. `hash` names the content the owner decided on;
 * `inAccount` that it points into the account's own folder (`folders`), which the
 * account's sessions can still change after that.
 */
export function publicEntry(held, tool, folders = []) {
  const { key, name, field, value, kind, replaces, hash } = held;
  const entry = {
    id: sha256(key).slice(0, 32),
    kind,
    name: String(name || field).slice(0, NAME_LENGTH),
    replaces,
    hash,
    inAccount: pointsInto(value, folders),
  };
  if (!isRecord(value)) return entry;
  if (kind === "mcp") {
    const server = publicMcp(name, value, "", tool);
    entry.detail = (server.url || server.command).slice(0, NAME_LENGTH);
    entry.argumentCount = server.argumentCount;
    entry.environmentKeys = server.environmentKeys.slice(0, 20);
  }
  if (kind === "marketplace") {
    // Claude Code nests it (`source.repo`, `source.url`), Codex names it directly.
    const source = isRecord(value.source) ? value.source : value;
    const from = [source.repo, source.url, source.path, source.source].find(
      (text) => typeof text === "string",
    );
    if (from) entry.detail = withoutSecrets(from).slice(0, NAME_LENGTH);
  }
  return entry;
}
