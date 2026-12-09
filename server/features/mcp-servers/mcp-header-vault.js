// The header values of MCP servers in the key vault: one record of kind mcp-header per
// header row, bound to the server's origin and the header's name, and a marker in the
// row instead of the value (mcp-header-markers.js). A server moves as a whole or not at
// all: every record is put and proven through one vault list before one transaction
// writes every marker; a server whose headers do not all fit the vault's rules
// (mcp-header-rules.js), or while the vault takes no records of the kind, keeps every
// value as plaintext with that reason. A vault that does not answer never leaves a
// value plaintext that was a marker, and never a marker without its record proven.
import { dropRecords, moveRecordSets } from "../ssh/vault-record-set.js";
import { MCP_HEADER_KIND, sameBinding, tokenPlacement } from "../ssh/vault-token-wire.js";
import { McpHeaderRows, isHeaderMarker, markerRef } from "./mcp-header-markers.js";
import { headerBinding, headerFileReason, headerOrigin } from "./mcp-header-rules.js";

const headerShape = (server) =>
  Boolean(server) &&
  (server.transport === "http" || server.transport === "sse") &&
  (server.auth ?? "headers") === "headers";

const limitRefusal = (error) =>
  error?.code === "SSH_VAULT_REFUSED" && error.reason === "limit";

export class McpHeaderVault {
  #listing = null;

  /**
   * `servers` the McpServerStore, `tokens` the token backend (file or vault),
   * `forwarderSocket` the vault's forwarder socket of this instance, or null.
   */
  constructor({ servers, tokens, forwarderSocket = null, log = console }) {
    Object.assign(this, { servers, tokens, forwarderSocket, log });
    this.rows = new McpHeaderRows({ servers });
    // Servers a full vault left plaintext, until their next try (memory only).
    this.fullIds = new Set();
  }
  get vaultMode() {
    return this.tokens?.mode === "vault";
  }

  // `{ id, url, transport, auth }` of the stored server, or null.
  server(serverId) {
    return (
      this.servers.db
        .prepare("SELECT id,url,transport,auth FROM servers WHERE id=?")
        .get(serverId) ?? null
    );
  }

  /** Whether a header row of the server holds a marker (in any mode). */
  vaulted(serverId) {
    return this.rows.rows(serverId).some((row) => isHeaderMarker(row.value));
  }

  /**
   * `{ refs, origin, socket }` of a server whose header values are in the vault, the
   * refs in header-name order; "missing" for a marker the vault does not hold, a
   * malformed one, or a record of another kind or binding; "no-vault" outside vault
   * mode, without a forwarder socket, or when the vault has not listed its records and
   * does not answer; null for a server without markers.
   */
  async target(serverId) {
    const marked = this.rows.rows(serverId).filter((row) => isHeaderMarker(row.value));
    if (!marked.length) return null;
    if (!this.vaultMode || !this.forwarderSocket) return "no-vault";
    const origin = headerOrigin(this.server(serverId)?.url);
    const found = marked.map(({ name, value }) => ({ name, ref: markerRef(value) }));
    if (!origin || found.some((entry) => !entry.ref)) return "missing";
    // Not listed yet (the vault did not answer at the start): ask it once for all lookups.
    if (found.some(({ ref }) => this.tokens.holds(ref) === null))
      await (this.#listing ??= Promise.resolve()
        .then(() => this.tokens.list())
        .catch(() => {})
        .finally(() => (this.#listing = null)));
    for (const { name, ref } of found) {
      const held = this.tokens.holds(ref);
      if (held === null) return "no-vault";
      if (!held) return "missing";
      const record = this.tokens.record(ref);
      const binding = headerBinding(origin, name);
      if (!record || record.kind !== binding.kind || !sameBinding(record, binding))
        return "missing";
    }
    return { refs: found.map(({ ref }) => ref), origin, socket: this.forwarderSocket };
  }

  // Why the plaintext headers of `server` stay files in vault mode, or null.
  fileReason(server, plain) {
    return (
      this.tokens.fileReasonFor(MCP_HEADER_KIND) ??
      headerFileReason({ url: server.url, headers: plain }) ??
      (this.fullIds.has(server.id) ? "vault-full" : null)
    );
  }

  /**
   * Where the header values of `server` (public or stored) live: `headerStorage`
   * "vault", "missing" (a marker whose record the vault lacks, or any marker outside
   * vault mode) or "file" (vault mode, with `headerFileReason`); both null without
   * header rows, for OAuth and stdio servers, and for plaintext in file mode.
   */
  storage(server) {
    const none = { headerStorage: null, headerFileReason: null };
    if (!headerShape(server)) return none;
    const rows = this.rows.rows(server.id);
    if (!rows.length) return none;
    const marked = rows.filter((row) => isHeaderMarker(row.value));
    if (marked.length) {
      const missing =
        !this.vaultMode ||
        marked.some((row) => {
          const ref = markerRef(row.value);
          return !ref || this.tokens.holds(ref) === false;
        });
      return { headerStorage: missing ? "missing" : "vault", headerFileReason: null };
    }
    if (!this.vaultMode) return none;
    const stored = this.server(server.id);
    if (!stored) return none;
    return {
      headerStorage: "file",
      headerFileReason: this.fileReason(stored, this.rows.plaintextOf(server.id)),
    };
  }

  /** The servers of `list` with `headerStorage` and `headerFileReason`. */
  decorate(list) {
    return list.map((server) => ({ ...server, ...this.storage(server) }));
  }

  /**
   * Moves the plaintext header values of one server into the vault, all or none: one
   * record per row, proven through one vault list, then every marker in one write while
   * the rows still hold exactly these values. True when the server moved. Records no
   * marker names after a refusal, a failed proof or a changed row are removed again; a
   * full vault (`limit`) remembers the server as "vault-full". A vault that does not
   * answer rejects (its records go with the start's reconciliation).
   */
  async moveServer(serverId) {
    if (!this.vaultMode) return false;
    const server = this.server(serverId);
    if (!headerShape(server)) return false;
    const rows = this.rows.rows(serverId);
    // A server with any marker is never mixed with new records.
    if (!rows.length || rows.some((row) => isHeaderMarker(row.value))) return false;
    const plain = Object.fromEntries(rows.map(({ name, value }) => [name, value]));
    if (
      this.tokens.fileReasonFor(MCP_HEADER_KIND) ||
      headerFileReason({ url: server.url, headers: plain })
    )
      return false;
    const refs = {};
    let held;
    try {
      held = await this.putAll(headerOrigin(server.url), plain, refs);
    } catch (error) {
      await dropRecords(this.tokens, Object.values(refs));
      if (!limitRefusal(error)) throw error;
      this.fullIds.add(serverId);
      return false;
    }
    this.fullIds.delete(serverId);
    if (held && this.rows.commit(serverId, refs, plain)) return true;
    await dropRecords(this.tokens, Object.values(refs));
    return false;
  }

  /**
   * Puts one record per `{ name: value }` of `values` for `origin`, filling `refs`,
   * and proves them all through one vault list: true when the vault holds each with
   * its kind and binding, false when it refused one (outside its limits, or while it
   * takes no records of the kind) or its list does not prove one. A refusal by the
   * vault itself (`SSH_VAULT_REFUSED`, such as `limit`) and an unreachable vault reject.
   */
  async putAll(origin, values, refs) {
    const bindings = Object.keys(values).map((name) => [
      name,
      headerBinding(origin, name),
    ]);
    for (const [name, binding] of bindings) {
      const ref = await this.tokens.put(binding, values[name]);
      if (!ref) return false;
      refs[name] = ref;
    }
    const listed = new Map((await this.tokens.list()).map((r) => [r.ref, r]));
    return bindings.every(([name, binding]) => {
      const record = listed.get(refs[name]);
      return record?.kind === binding.kind && sameBinding(record, binding);
    });
  }

  /**
   * The start's move: every header server whose values are all plaintext and fit the
   * vault's rules, up to four at once (moveRecordSets); a vault that stops answering
   * ends the run. Never throws. Resolves with `{ moved, left, reason, movedIds }`; one
   * log line without a name or value counts the servers left.
   */
  async moveAll() {
    if (!this.vaultMode) return { moved: 0, left: 0, reason: null, movedIds: [] };
    // A server outside the vault's rules stays a file without a try or a log line: its
    // storage line names the reason.
    const entries = this.rows
      .headerServers()
      .filter(
        (entry) =>
          !Object.keys(entry.refs).length &&
          Object.keys(entry.plain).length &&
          !this.vaulted(entry.serverId) &&
          !headerFileReason({ url: entry.url, headers: entry.plain }),
      );
    const movedIds = [];
    const result = await moveRecordSets(
      entries,
      async ({ serverId }) => {
        const moved = await this.moveServer(serverId);
        if (moved) movedIds.push(serverId);
        return moved;
      },
      {
        tokens: this.tokens,
        kind: MCP_HEADER_KIND,
        refusal: (kindReason) =>
          `the key vault takes no MCP header values yet (${kindReason})`,
      },
    );
    if (result.left) {
      const left = `${result.left} MCP ${result.left === 1 ? "server keeps its" : "servers keep their"} header values as plaintext`;
      this.log.warn(
        result.reason
          ? `${left}: ${result.reason}.`
          : `${left} (refused by the key vault, the vault full, or changed during the move).`,
      );
    }
    return { ...result, movedIds };
  }

  /**
   * The adapter of the start's reconciliation, status counts and take-in
   * (token-backend.js), with the refs grouped per server. `commit` is never used: the
   * move is `moveAll`. `plaintext()` has one entry per plaintext header row of an http
   * or sse header server; a server outside the vault's rules has no placement, so the
   * counts read "outside-limits" for it.
   */
  tokenStore() {
    return {
      kind: MCP_HEADER_KIND,
      markers: () => this.rows.markers(),
      markerGroups: () => this.rows.markerGroups(),
      plaintext: () =>
        this.rows.headerServers().flatMap(({ serverId, url, plain }) => {
          const fits = !headerFileReason({ url, headers: plain });
          const origin = headerOrigin(url);
          return Object.entries(plain).map(([name, secret]) => ({
            id: serverId,
            origin,
            placement: fits
              ? tokenPlacement({ in: "header", name: name.toLowerCase(), prefix: "" })
              : null,
            secret,
          }));
        }),
      commit: () => false,
      settle: () => {},
      takeIn: (ref, secret) => this.rows.takeIn(ref, secret),
    };
  }
}
