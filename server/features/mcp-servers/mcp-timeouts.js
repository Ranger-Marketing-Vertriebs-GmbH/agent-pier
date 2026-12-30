import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { cliDriver } from "../clis/drivers.js";

/**
 * Optional per-server timeouts in whole seconds (docs/mcp.md, "Timeouts"). Startup:
 * up to 10 minutes, enough for a first `npx`/`uvx` download, short enough that a
 * server that never answers does not hold a session start for long. Tool calls: up to
 * an hour, for long analyses (decompilers, builds); beyond that an agent turn waits on
 * one call for longer than anyone watches it.
 */
export const timeoutBounds = Object.freeze({
  startupTimeoutSec: Object.freeze({ min: 1, max: 600 }),
  toolTimeoutSec: Object.freeze({ min: 1, max: 3600 }),
});
export const timeoutFields = Object.keys(timeoutBounds);

const messageKeys = {
  startupTimeoutSec: "invalidStartupTimeout",
  toolTimeoutSec: "invalidToolTimeout",
};
const within = (field, value) =>
  Number.isInteger(value) &&
  value >= timeoutBounds[field].min &&
  value <= timeoutBounds[field].max;

/**
 * A timeout from a create or update body: undefined keeps the stored one, null or ""
 * clears it, a whole number of seconds within the bounds sets it. Anything else is
 * refused (400 MCP_SERVER_TIMEOUT_INVALID with the `field`).
 */
export function cleanTimeout(field, value) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (within(field, value)) return value;
  throw Object.assign(problem(serverMessages.mcpServers[messageKeys[field]], 400), {
    code: "MCP_SERVER_TIMEOUT_INVALID",
    field,
  });
}

/** A stored timeout; one outside the bounds (a crafted backup) reads as none. */
export const readTimeout = (field, value) => (within(field, value) ? value : null);

/** The public fields of the timeouts a definition sets. */
export const publicTimeouts = (definition) =>
  Object.fromEntries(
    timeoutFields
      .filter((field) => definition[field] != null)
      .map((field) => [field, definition[field]]),
  );

/**
 * The native keys of a definition's timeouts (docs/cli-mcp-qualification.md). Codex has
 * both in seconds. Claude Code has one per-server `timeout` in milliseconds that bounds
 * each tool call; it carries the tool timeout. OpenCode has `timeout.startup` and
 * `timeout.execution` in milliseconds. Its catalog timeout and Claude Code's startup
 * timeout are not managed.
 */
export function nativeTimeouts(cli, definition) {
  const written = (fields) =>
    Object.fromEntries(
      Object.entries(fields).flatMap(([key, { members, field, scale }]) => {
        if (members) {
          const value = written(members);
          return Object.keys(value).length ? [[key, value]] : [];
        }
        const value = definition[field] ?? null;
        return value === null ? [] : [[key, value * scale]];
      }),
    );
  return written(cliDriver(cli).mcp.timeouts);
}

/** The central timeouts `cli` can express. */
export const expressedTimeouts = (cli) =>
  Object.values(cliDriver(cli).mcp.timeouts).flatMap(({ members, field }) =>
    members ? Object.values(members).map((member) => member.field) : [field],
  );

/** The native timeout keys of `cli`, read by `timeoutsFromNative`. */
export const nativeTimeoutKeys = (cli) => Object.keys(cliDriver(cli).mcp.timeouts);

/**
 * The central timeouts of a native entry, `{ values }`, or `{ key }` naming the first
 * key AgentPier cannot hold: a value outside the bounds or not in whole seconds, or a
 * member it has no field for (`timeout.catalog`).
 */
export function timeoutsFromNative(cli, entry) {
  const values = { startupTimeoutSec: null, toolTimeoutSec: null };
  const read = (native, { field, scale }) => {
    const value = typeof native === "number" ? native / scale : NaN;
    if (!within(field, value)) return false;
    values[field] = value;
    return true;
  };
  for (const [key, timeout] of Object.entries(cliDriver(cli).mcp.timeouts)) {
    const native = entry[key];
    if (native === undefined) continue;
    const { members } = timeout;
    if (!members) {
      if (!read(native, timeout)) return { key };
    } else if (native && typeof native === "object" && !Array.isArray(native)) {
      for (const [name, value] of Object.entries(native))
        if (!Object.hasOwn(members, name) || !read(value, members[name]))
          return { key: `${key}.${name}` };
    } else {
      // One number for all of them. As a tool timeout it may exceed what a start may
      // take; the start then keeps the CLI's default.
      const taken = Object.values(members).filter((member) => read(native, member));
      if (!taken.some(({ field }) => field === "toolTimeoutSec")) return { key };
    }
  }
  return { values };
}

/** The timeouts of a stored `servers` row. */
export const rowTimeouts = (row) => ({
  startupTimeoutSec: readTimeout("startupTimeoutSec", row.startup_timeout_sec),
  toolTimeoutSec: readTimeout("toolTimeoutSec", row.tool_timeout_sec),
});

/** The timeouts of a full definition (stored merged with a patch); none is null. */
export const inputTimeouts = (input) =>
  Object.fromEntries(
    timeoutFields.map((field) => [field, cleanTimeout(field, input[field]) ?? null]),
  );
