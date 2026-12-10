// The header values of MCP servers in the key vault: one record of kind mcp-header per
// header row, bound to the server's origin and the header's name, and a marker in the
// row instead of the value (mcp-header-markers.js). A server moves as a whole or not at
// all: every record is put and proven through one vault list before one transaction
// writes every marker; a server whose headers do not all fit the vault's rules
// (mcp-header-rules.js), or while the vault takes no records of the kind, keeps every
// value as plaintext with that reason. A vault that does not answer never leaves a
// value plaintext that was a marker, and never a marker without its record proven.
// A save (seal, settle) puts the records of new values first and hands the store the
// server's complete header map with their markers; the records a save replaced or
// dropped go after it.
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { record } from "../extensions/mcp-config.js";
import { vaultUnreachable } from "../ssh/ssh-errors.js";
import { dropRecords } from "../ssh/vault-record-set.js";
import { MCP_HEADER_KIND, sameBinding, tokenPlacement } from "../ssh/vault-token-wire.js";
import {
  McpHeaderRows,
  headerMarker,
  isHeaderMarker,
  markerRef,
} from "./mcp-header-markers.js";
import {
  headerShape,
  limitRefusal,
  moveAll,
  moveServer,
  putHeaderRecords,
} from "./mcp-header-move.js";
import { headerBinding, headerFileReason, headerOrigin } from "./mcp-header-rules.js";

const messages = serverMessages.mcpServers;
const codeOf = (error) =>
  /^[A-Z0-9_]{1,40}$/.test(error?.code ?? "") ? error.code : "ERROR";
const coded = (message, code) => Object.assign(problem(message, 409), { code });
const reenter = () => coded(messages.headersReenter, "MCP_HEADERS_REENTER");
const vaultFull = () => coded(messages.headersVaultFull, "MCP_HEADERS_VAULT_FULL");

export class McpHeaderVault {
  #listing = null;

  /**
   * `servers` the McpServerStore, `tokens` the token backend (file or vault),
   * `forwarderSocket` the vault's forwarder socket of this instance, or null.
   * `cleanCopies(values)` removes values that moved into the vault from the managed
   * profiles' first-sharing copies (SharedCliProfiles.cleanCopies), or null.
   */
  constructor({
    servers,
    tokens,
    forwarderSocket = null,
    log = console,
    cleanCopies = null,
  }) {
    Object.assign(this, { servers, tokens, forwarderSocket, log, cleanCopies });
    this.rows = new McpHeaderRows({ servers });
    // Servers a full vault left plaintext, until their next try (memory only).
    this.fullIds = new Set();
  }
  get vaultMode() {
    return this.tokens?.mode === "vault";
  }
  /**
   * Whether the proxy can serve a vaulted server here: vault mode with a forwarder
   * socket. Outside it (file mode, or no token backend) the CLIs and agents skip it.
   */
  get serves() {
    return this.vaultMode && !!this.forwarderSocket;
  }
  /**
   * Why the vault takes no header values now: the backend's reason for the kind, else
   * "no-forwarder" without a forwarder socket (nothing could serve them); null when it
   * takes them.
   */
  kindReason() {
    return (
      this.tokens.fileReasonFor(MCP_HEADER_KIND) ??
      (this.forwarderSocket ? null : "no-forwarder")
    );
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
   * `{ refs, names, origin, socket }` of a server whose header values are in the vault,
   * the refs and their lower-case header names in header-name order; "missing" for a
   * marker the vault does not hold, a malformed one, or a record of another kind or
   * binding, or a server whose other rows are plaintext (never half its headers);
   * "no-vault" outside vault mode, without a forwarder socket, or when the vault has
   * not listed its records and does not answer; null for a server without markers.
   */
  async target(serverId) {
    const rows = this.rows.rows(serverId);
    const marked = rows.filter((row) => isHeaderMarker(row.value));
    if (!marked.length) return null;
    if (!this.vaultMode || !this.forwarderSocket) return "no-vault";
    if (marked.length < rows.length) return "missing";
    const origin = headerOrigin(this.server(serverId)?.url);
    const found = marked.map(({ name, value }) => ({ name, ref: markerRef(value) }));
    if (!origin || found.some((entry) => !entry.ref)) return "missing";
    // Not listed yet (the vault did not answer at the start): ask it once for all
    // lookups.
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
    return {
      refs: found.map(({ ref }) => ref),
      names: found.map(({ name }) => name.toLowerCase()),
      origin,
      socket: this.forwarderSocket,
    };
  }

  // Why the plaintext headers of `server` stay files in vault mode, or null.
  fileReason(server, plain) {
    return (
      this.kindReason() ??
      headerFileReason({ url: server.url, headers: plain }) ??
      (this.fullIds.has(server.id) ? "vault-full" : null)
    );
  }

  /**
   * Where the header values of `server` (public or stored) live: `headerStorage`
   * "vault", "missing" (a marker whose record the vault lacks, a marker beside a
   * plaintext row, or any marker outside vault mode) or "file" (vault mode, with
   * `headerFileReason`); both null without header rows, for OAuth and stdio servers,
   * and for plaintext in file mode.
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
        marked.length < rows.length ||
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

  /** True when the server's header values moved into the vault (mcp-header-move.js). */
  moveServer(serverId) {
    return moveServer(this, serverId);
  }

  /**
   * Hands `values`, plaintext header values that just moved into the vault, to
   * `cleanCopies` (AGENTPIER-542). Only in memory: a failure logs a code, never a value.
   */
  cleanMoved(values) {
    if (!this.cleanCopies || !values.length) return;
    try {
      this.cleanCopies(values);
    } catch (error) {
      this.log.warn(
        `MCP header values could not be removed from first-sharing copies (${codeOf(error)}).`,
      );
    }
  }

  /** The start's move of every header server (mcp-header-move.js). */
  moveAll() {
    return moveAll(this);
  }

  /**
   * Prepares a save of server `id` (null for a new one) with `input` before the store
   * writes it: `{ input, added, before, full }`, `input` the one to store, `added` the
   * refs put for it, `before` the refs the server named before. A header value that is
   * a marker is refused (400) in every mode. In vault mode, for an http or sse header
   * server after the save whose headers all fit the vault's rules: every value that is
   * not a marker (the input's and the stored plaintext) is put and proven, and the
   * input carries the complete header map with the markers. A stored marker that would
   * stay under another origin, or on a server that leaves the vault's rules, needs
   * every header again (409 MCP_HEADERS_REENTER). A full vault refuses a server that
   * has markers (409 MCP_HEADERS_VAULT_FULL) and leaves any other plaintext (`full`).
   * A vault that does not answer fails the save (503); nothing falls back to plaintext.
   * Outside vault mode a save that would leave a stored marker beside plaintext needs
   * every header again (409 MCP_HEADERS_REENTER); one that gives every header stores
   * them as plaintext.
   */
  async seal(id, input) {
    const before = id ? Object.values(this.rows.refsOf(id)) : [];
    const same = { input, added: [], before, full: false };
    if (!record(input)) return same;
    if (record(input.headers) && Object.values(input.headers).some(isHeaderMarker))
      throw problem(messages.headerValueReserved, 400);
    // File mode without markers stays as it was.
    if (!this.vaultMode && !(id && this.vaulted(id))) return same;
    const after = this.after(id, input);
    if (!after || !Object.keys(after.values).length) return same;
    const entries = Object.entries(after.values);
    const kept = entries.filter(([, value]) => isHeaderMarker(value));
    const plain = Object.fromEntries(
      entries.filter(([, value]) => !isHeaderMarker(value)),
    );
    // Outside vault mode nothing seals: a stored marker beside plaintext would leave
    // a server served with part of its headers, so every header is needed again.
    if (!this.vaultMode) {
      if (kept.length && Object.keys(plain).length) throw reenter();
      return same;
    }
    // A kept marker's record fits the rules already: its value is not known here.
    const shape = Object.fromEntries(
      entries.map(([name, value]) => [name, isHeaderMarker(value) ? "kept" : value]),
    );
    const origin = headerOrigin(after.url);
    if (this.kindReason() || headerFileReason({ url: after.url, headers: shape })) {
      if (kept.length) throw reenter();
      return same;
    }
    if (kept.length && id && headerOrigin(this.server(id)?.url) !== origin)
      throw reenter();
    if (!Object.keys(plain).length) return same;
    const refs = {};
    let outcome;
    try {
      outcome = await putHeaderRecords(this.tokens, origin, plain, refs);
    } catch (error) {
      await dropRecords(this.tokens, Object.values(refs));
      if (!limitRefusal(error)) throw error;
      if (before.length) throw vaultFull();
      return { ...same, full: true };
    }
    if (outcome !== "held") {
      await dropRecords(this.tokens, Object.values(refs));
      if (outcome === "unproven") throw vaultUnreachable();
      // The vault takes no records of the kind since the last probe.
      if (kept.length) throw reenter();
      return same;
    }
    const headers = Object.fromEntries(
      entries.map(([name, value]) => [
        name,
        Object.hasOwn(refs, name) ? headerMarker(refs[name]) : value,
      ]),
    );
    for (const name of after.dropped) headers[name] = null;
    const moved = Object.values(plain);
    return {
      input: { ...input, headers },
      added: Object.values(refs),
      before,
      full: false,
      // Called by `settle` once the store took the save; the values stay in the
      // closure, out of the result's data.
      cleanMoved: () => this.cleanMoved(moved),
    };
  }

  // `{ url, values, dropped }` of the header server `input` makes of `id` (null: a new
  // one): `values` the header map after the save (input values, stored plaintext and
  // stored markers), `dropped` the names the input removes; null for stdio and OAuth.
  // Throws what the store's update would.
  after(id, input) {
    let target = input;
    if (id) {
      const { after } = this.servers.previewUpdate(id, input);
      target = after;
    }
    if (!headerShape({ transport: target.transport, auth: target.auth ?? "headers" }))
      return null;
    const values = id
      ? Object.fromEntries(this.rows.rows(id).map(({ name, value }) => [name, value]))
      : {};
    const dropped = [];
    for (const [name, value] of Object.entries(
      record(input.headers) ? input.headers : {},
    ))
      if (value === null) {
        dropped.push(name);
        delete values[name];
      } else values[name] = value;
    return { url: target.url, values, dropped };
  }

  /**
   * After a save prepared by `seal` (`ok` whether the store took it): removes each ref
   * of `before` and `added` no marker of the store names any more; with `ok`, a server
   * a full vault left plaintext (`full`) is remembered as "vault-full", and the values
   * the save moved leave the first-sharing copies (`cleanMoved`). Best effort.
   */
  async settle({
    id = null,
    before = [],
    added = [],
    ok = false,
    full = false,
    cleanMoved = null,
  } = {}) {
    if (ok) cleanMoved?.();
    if (ok && id) {
      if (full) this.fullIds.add(id);
      else if (added.length) this.fullIds.delete(id);
    }
    await this.forget([...before, ...added]);
  }

  /** Removes the records of `refs` no marker names (a removed server's). Best effort. */
  async forget(refs) {
    try {
      const named = new Set(this.rows.markers());
      await dropRecords(
        this.tokens,
        refs.filter((ref) => !named.has(ref)),
      );
    } catch {
      // A record left behind goes with the start's reconciliation.
    }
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
