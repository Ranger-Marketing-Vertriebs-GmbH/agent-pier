// OpenCode's native MCP entry (docs/cli-mcp-qualification.md): `mcp.servers` in
// opencode.json; a file in the OpenCode 1 format holds `mcp.<name>` with `enabled`.
// Its `remote` cannot tell SSE from HTTP. Imports nothing: the parse helpers arrive as
// `shape`.

/** The native entry of a central server `entry`. */
export function toNative(entry) {
  if (entry.transport === "stdio")
    return {
      type: "local",
      command: [entry.command, ...entry.args],
      environment: entry.env,
      ...(entry.cwd ? { cwd: entry.cwd } : {}),
      disabled: false,
    };
  const oauth = entry.auth === "oauth";
  const headers =
    !oauth && Object.keys(entry.headers || {}).length ? entry.headers : null;
  return {
    type: "remote",
    url: entry.url,
    ...(oauth
      ? { oauth: entry.oauthScope ? { scope: entry.oauthScope } : {} }
      : headers
        ? { headers }
        : {}),
    disabled: false,
  };
}

/** A native entry as central fields; `shape` holds the parse helpers. */
export function fromNative(entry, shape) {
  const { stdio, remote, extra, record, unsupported, fail } = shape;
  if (entry.enabled === false) return unsupported(["enabled"]);
  if (entry.disabled !== undefined && entry.disabled !== false)
    return unsupported(["disabled"]);
  if (entry.type === "local") {
    const keys = extra(entry, [
      "type",
      "command",
      "environment",
      "cwd",
      "enabled",
      "disabled",
    ]);
    if (keys.length) return unsupported(keys);
    if (!Array.isArray(entry.command) || !entry.command.length) fail();
    const [command, ...args] = entry.command;
    return stdio(command, args, entry.environment, entry.cwd ?? null);
  }
  if (entry.type !== "remote") return unsupported(["type"]);
  const keys = extra(entry, ["type", "url", "headers", "oauth", "enabled", "disabled"]);
  if (keys.length) return unsupported(keys);
  if (entry.oauth === undefined) return remote("http", entry.url, entry.headers);
  if (!record(entry.oauth) || extra(entry.oauth, ["scope"]).length || entry.headers)
    return unsupported(["oauth"]);
  if (entry.oauth.scope !== undefined && typeof entry.oauth.scope !== "string") fail();
  return remote("http", entry.url, {}, entry.oauth.scope ?? "");
}

/**
 * Native timeout keys, in read and write order. `members`: the key holds an object with
 * these; an OpenCode 1 file has one number, which OpenCode 2 reads as each of them. Its
 * third member, `catalog` (listing tools and prompts), has no central field.
 */
export const timeouts = {
  timeout: {
    members: {
      startup: { field: "startupTimeoutSec", scale: 1000 },
      execution: { field: "toolTimeoutSec", scale: 1000 },
    },
  },
};
export const remoteSseAsHttp = true;
export const keepsOAuthScope = false;
