// The move of plaintext MCP header values into the key vault, a whole server at a
// time (McpHeaderVault.moveServer and moveAll in mcp-header-vault.js): one record per
// header row, proven through one vault list, then every marker in one write.
import { dropRecords, moveRecordSets } from "../ssh/vault-record-set.js";
import { MCP_HEADER_KIND, sameBinding } from "../ssh/vault-token-wire.js";
import { isHeaderMarker } from "./mcp-header-markers.js";
import { headerBinding, headerFileReason, headerOrigin } from "./mcp-header-rules.js";

/** Whether a server (stored or public) is an http or sse server with header auth. */
export const headerShape = (server) =>
  Boolean(server) &&
  (server.transport === "http" || server.transport === "sse") &&
  (server.auth ?? "headers") === "headers";

/** Whether the vault refused a record because it holds the most it allows. */
export const limitRefusal = (error) =>
  error?.code === "SSH_VAULT_REFUSED" && error.reason === "limit";

/**
 * Moves the plaintext header values of one server into the vault, all or none: one
 * record per row, proven through one vault list, then every marker in one write while
 * the rows still hold exactly these values. True when the server moved. Records no
 * marker names after a refusal, a failed proof or a changed row are removed again; a
 * full vault (`limit`) remembers the server as "vault-full". A vault that does not
 * answer rejects (its records go with the start's reconciliation). The moved values
 * leave the first-sharing copies (`vault.cleanMoved`) at once, or, with `moved` (an
 * array), are added to it for the caller to clean once.
 */
export async function moveServer(vault, serverId, moved = null) {
  if (!vault.vaultMode) return false;
  const server = vault.server(serverId);
  if (!headerShape(server)) return false;
  const rows = vault.rows.rows(serverId);
  // A server with any marker is never mixed with new records.
  if (!rows.length || rows.some((row) => isHeaderMarker(row.value))) return false;
  const plain = Object.fromEntries(rows.map(({ name, value }) => [name, value]));
  if (vault.kindReason() || headerFileReason({ url: server.url, headers: plain }))
    return false;
  const refs = {};
  let held;
  try {
    held = await putHeaderRecords(vault.tokens, headerOrigin(server.url), plain, refs);
  } catch (error) {
    await dropRecords(vault.tokens, Object.values(refs));
    if (!limitRefusal(error)) throw error;
    vault.fullIds.add(serverId);
    return false;
  }
  vault.fullIds.delete(serverId);
  if (held === "held" && vault.rows.commit(serverId, refs, plain)) {
    if (moved) moved.push(...Object.values(plain));
    else vault.cleanMoved(Object.values(plain));
    return true;
  }
  await dropRecords(vault.tokens, Object.values(refs));
  return false;
}

/**
 * Puts one record per `{ name: value }` of `values` for `origin`, filling `refs`,
 * and proves them all through one vault list: "held" when the vault holds each with
 * its kind and binding, "refused" when the backend left one a file (outside its
 * limits, or while the vault takes no records of the kind), "unproven" when its list
 * does not prove one. A refusal by the vault itself (`SSH_VAULT_REFUSED`, such as
 * `limit`) and an unreachable vault reject.
 */
export async function putHeaderRecords(tokens, origin, values, refs) {
  const bindings = Object.keys(values).map((name) => [name, headerBinding(origin, name)]);
  for (const [name, binding] of bindings) {
    const ref = await tokens.put(binding, values[name]);
    if (!ref) return "refused";
    refs[name] = ref;
  }
  const listed = new Map((await tokens.list()).map((r) => [r.ref, r]));
  const held = bindings.every(([name, binding]) => {
    const record = listed.get(refs[name]);
    return record?.kind === binding.kind && sameBinding(record, binding);
  });
  return held ? "held" : "unproven";
}

/**
 * The start's move: every header server whose values are all plaintext and fit the
 * vault's rules, up to four at once (moveRecordSets); a vault that stops answering
 * ends the run; the values of every server moved leave the first-sharing copies in one
 * sweep at the end. Never throws. Resolves with `{ moved, left, reason, movedIds }`; one
 * log line without a name or value counts the servers left.
 */
export async function moveAll(vault) {
  if (!vault.vaultMode) return { moved: 0, left: 0, reason: null, movedIds: [] };
  // A server outside the vault's rules stays a file without a try or a log line: its
  // storage line names the reason.
  const entries = vault.rows
    .headerServers()
    .filter(
      (entry) =>
        !Object.keys(entry.refs).length &&
        Object.keys(entry.plain).length &&
        !vault.vaulted(entry.serverId) &&
        !headerFileReason({ url: entry.url, headers: entry.plain }),
    );
  const movedIds = [];
  const values = [];
  const result = await moveRecordSets(
    entries,
    async ({ serverId }) => {
      const moved = await moveServer(vault, serverId, values);
      if (moved) movedIds.push(serverId);
      return moved;
    },
    {
      // The vault's reason for the kind, or "no-forwarder" when nothing could serve it.
      tokens: {
        probe: () => vault.tokens.probe(),
        fileReasonFor: () => vault.kindReason(),
      },
      kind: MCP_HEADER_KIND,
      refusal: (kindReason) =>
        `the key vault takes no MCP header values yet (${kindReason})`,
    },
  );
  vault.cleanMoved(values);
  if (result.left) {
    const left = `${result.left} MCP ${result.left === 1 ? "server keeps its" : "servers keep their"} header values as plaintext`;
    vault.log.warn(
      result.reason
        ? `${left}: ${result.reason}.`
        : `${left} (refused by the key vault, the vault full, or changed during the move).`,
    );
  }
  return { ...result, movedIds };
}
