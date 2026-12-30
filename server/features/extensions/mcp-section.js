// Where a CLI config's MCP section (`data[key]`) keeps its servers. OpenCode 2 holds
// them in `mcp.servers` (definition `mcpServersKey`); a file in the OpenCode 1 format
// still holds them as `mcp.<name>`. OpenCode reads both, the new one winning per name.
import { cliDefinition } from "../clis/catalog.js";

const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);
const own = Object.hasOwn;

/** The key of the nested server map in the `key` section of `tool`, or null. */
export const serversKey = (tool, key) =>
  key === "mcp" ? (cliDefinition(tool).mcpServersKey ?? null) : null;

/**
 * Whether `section[name]` is a server of the old format. `servers` and `timeout` are
 * settings of the new format unless they hold a server (a `type`), as OpenCode reads it.
 */
export const isOldServer = (section, name) =>
  own(section, name) &&
  (!["servers", "timeout"].includes(name) || typeof section[name]?.type === "string");

/** A server of the old format in the current one, as OpenCode 2 itself reads it. */
export function currentServer({ enabled, timeout, oauth, ...server }) {
  return {
    ...server,
    ...(isRecord(oauth)
      ? {
          oauth: Object.fromEntries(
            Object.entries(oauth).map(([key, value]) => [OAUTH_KEYS[key] ?? key, value]),
          ),
        }
      : oauth !== undefined && { oauth }),
    ...(enabled !== undefined && { disabled: !enabled }),
    ...(timeout !== undefined && {
      timeout:
        typeof timeout === "number"
          ? { startup: timeout, catalog: timeout, execution: timeout }
          : timeout,
    }),
  };
}
const OAUTH_KEYS = {
  clientId: "client_id",
  clientSecret: "client_secret",
  callbackPort: "callback_port",
  redirectUri: "redirect_uri",
};

/** The nested server map of `section`, or an empty one. */
export const nestedServers = (section, nested) =>
  isRecord(section?.[nested]) && !isOldServer(section, nested) ? section[nested] : {};

/**
 * Two OpenCode `mcp` sections as one, `primary` winning per server name, wherever
 * either side holds that name.
 */
export function mergeMcpSections(first, second) {
  // A section of another type holds no server.
  const primary = isRecord(first) ? first : {};
  const fallback = isRecord(second) ? second : {};
  const taken = new Set([
    ...Object.keys(primary).filter((name) => isOldServer(primary, name)),
    ...Object.keys(nestedServers(primary, "servers")),
  ]);
  const without = (entries) =>
    Object.fromEntries(Object.entries(entries).filter(([name]) => !taken.has(name)));
  const servers = {
    ...without(nestedServers(fallback, "servers")),
    ...nestedServers(primary, "servers"),
  };
  const kept = Object.fromEntries(
    Object.entries(fallback).filter(
      ([name]) => !isOldServer(fallback, name) || !taken.has(name),
    ),
  );
  return {
    ...kept,
    ...primary,
    ...(Object.keys(servers).length ? { servers } : {}),
  };
}

/** Every server of the `key` section of `data` as `{ [name]: entry }`, both formats. */
export function mcpEntries(tool, data, key) {
  const section = data?.[key];
  if (!isRecord(section)) return {};
  const nested = serversKey(tool, key);
  if (!nested) return section;
  return Object.fromEntries([
    ...Object.entries(section).filter(([name]) => isOldServer(section, name)),
    ...Object.entries(nestedServers(section, nested)),
  ]);
}

/**
 * `data` with server `name` of the `key` section set to `entry`, or removed when it is
 * undefined: the new format gets the entry, an old-format one of that name goes.
 */
export function withMcpEntry(tool, data, key, name, entry) {
  const nested = serversKey(tool, key);
  if (entry === undefined && data[key] === undefined) return data;
  const section = { ...(data[key] || {}) };
  if (!nested) {
    if (entry === undefined) delete section[name];
    else section[name] = entry;
    return { ...data, [key]: section };
  }
  if (isOldServer(section, name)) delete section[name];
  const servers = nestedServers(section, nested);
  if (entry !== undefined) section[nested] = { ...servers, [name]: entry };
  else if (own(servers, name)) {
    const { [name]: _removed, ...rest } = servers;
    section[nested] = rest;
  }
  return { ...data, [key]: section };
}
