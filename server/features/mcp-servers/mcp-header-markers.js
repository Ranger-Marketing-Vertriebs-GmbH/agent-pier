// Header values of MCP servers that live in the key vault. The store keeps a marker
// in place of such a value: `HEADER_MARKER_PREFIX` followed by the record's ref, in the
// same `server_secrets` row. The marker lives in the value, not in a table of its own,
// so that the backup code stays as it is: a credentials capsule carries the
// `server_secrets` rows and a restore checks them with `values()` (mcp-config.js),
// which refuses NUL, CR and LF but takes the marker's leading U+001F. A value that
// starts with the prefix is never handed out as a header (`McpServerStore.secrets()`
// skips it) and never adopted from a CLI file (cli-native.js).
import { record, values } from "../extensions/mcp-config.js";
import { erasePlaintext } from "../../lib/plaintext-erasure.js";
import { checkedRef, validRef } from "../ssh/vault-token-wire.js";

export const HEADER_MARKER_PREFIX = "\x1fagentpier-vault:";

/** The marker that stands for the vault record `ref`. */
export const headerMarker = (ref) => `${HEADER_MARKER_PREFIX}${checkedRef(ref)}`;

/** Whether a stored value is a marker (well-formed or not): never sent as a header. */
export const isHeaderMarker = (value) =>
  typeof value === "string" && value.startsWith(HEADER_MARKER_PREFIX);

/** The ref of a well-formed marker, or null. */
export function markerRef(value) {
  if (!isHeaderMarker(value)) return null;
  const ref = value.slice(HEADER_MARKER_PREFIX.length);
  return validRef(ref) ? ref : null;
}

// `{ [name]: value }` of server `id`'s header rows.
const headerMap = (db, id) =>
  Object.fromEntries(
    db
      .prepare(
        "SELECT name,value FROM server_secrets WHERE server_id=? AND kind='header'",
      )
      .all(id)
      .map(({ name, value }) => [name, value]),
  );

/**
 * Runs `write`, a store write with its own transaction that may replace or delete
 * header rows of server `id`, so that no plaintext header value it replaces or deletes
 * stays in the database file, its free pages or its WAL, when the server holds a
 * marker before the write or `headers` (the header map the write stores) carries one:
 * such a server's values belong in the vault. Any other write runs as it is.
 */
export function eraseHeaderRows(db, id, headers, write) {
  const before = Object.entries(headerMap(db, id));
  const plain = before.filter(([, value]) => !isHeaderMarker(value));
  const vaulted =
    before.some(([, value]) => isHeaderMarker(value)) ||
    (record(headers) && Object.values(headers).some(isHeaderMarker));
  if (!plain.length || !vaulted) return write();
  return erasePlaintext(db, (erased) => {
    const result = write();
    const after = headerMap(db, id);
    if (plain.some(([name, value]) => after[name] !== value)) erased();
    return result;
  });
}

const sameMap = (a, b) => {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && b[key] === a[key])
  );
};

/** The header rows of the MCP server store, as plaintext values and as markers. */
export class McpHeaderRows {
  constructor({ servers }) {
    this.servers = servers;
    this.db = servers.db;
  }
  // `[{ name, value }]` of a server's header rows, ordered by name.
  rows(serverId) {
    return this.db
      .prepare(
        "SELECT name,value FROM server_secrets WHERE server_id=? AND kind='header' ORDER BY name",
      )
      .all(serverId);
  }
  /** `{ [name]: ref }` of the header rows that hold a well-formed marker. */
  refsOf(serverId) {
    const out = {};
    for (const { name, value } of this.rows(serverId)) {
      const ref = markerRef(value);
      if (ref) out[name] = ref;
    }
    return out;
  }
  /** `{ [name]: value }` of the header rows that hold no marker. */
  plaintextOf(serverId) {
    const out = {};
    for (const { name, value } of this.rows(serverId))
      if (!isHeaderMarker(value)) out[name] = value;
    return out;
  }
  /** The http and sse servers with header auth and at least one header row. */
  headerServers() {
    return this.db
      .prepare(
        "SELECT id,url,transport,auth FROM servers WHERE transport IN ('http','sse') AND auth='headers' AND EXISTS (SELECT 1 FROM server_secrets WHERE server_id=servers.id AND kind='header') ORDER BY name",
      )
      .all()
      .map((row) => ({
        serverId: row.id,
        url: row.url,
        transport: row.transport,
        auth: row.auth,
        refs: this.refsOf(row.id),
        plain: this.plaintextOf(row.id),
      }));
  }
  /**
   * Replaces every header row of the server by the marker of `refs[name]`, only when
   * its rows are exactly `expected` (same names, same plaintext values, none a marker)
   * and `refs` names a valid ref for each; else false and nothing changes. The
   * plaintext leaves no copy behind.
   */
  commit(serverId, refs, expected) {
    if (Object.values(expected ?? {}).some(isHeaderMarker)) return false;
    return erasePlaintext(this.db, (erased) =>
      this.servers.transaction(() => {
        const current = Object.fromEntries(
          this.rows(serverId).map(({ name, value }) => [name, value]),
        );
        if (!sameMap(current, expected)) return false;
        const names = Object.keys(current);
        if (
          names.length === 0 ||
          Object.keys(refs).length !== names.length ||
          !names.every((name) => Object.hasOwn(refs, name) && validRef(refs[name]))
        )
          return false;
        const put = this.db.prepare(
          "UPDATE server_secrets SET value=? WHERE server_id=? AND kind='header' AND name=?",
        );
        for (const name of names) put.run(headerMarker(refs[name]), serverId, name);
        erased();
        return true;
      }),
    );
  }
  /**
   * Writes `value` back into the row whose value is the marker of `ref`, when the
   * store would take it as a header value; false when no row holds that marker.
   */
  takeIn(ref, value) {
    if (!validRef(ref) || isHeaderMarker(value)) return false;
    try {
      values({ x: value }, true);
    } catch {
      return false;
    }
    // Nothing plaintext is removed: the erase stays a no-op.
    return erasePlaintext(this.db, () =>
      this.servers.transaction(
        () =>
          this.db
            .prepare("UPDATE server_secrets SET value=? WHERE kind='header' AND value=?")
            .run(value, headerMarker(ref)).changes > 0,
      ),
    );
  }
  // `[{ serverId, ref }]` of every well-formed marker, by server and name.
  held() {
    return this.db
      .prepare(
        "SELECT server_id,value FROM server_secrets WHERE kind='header' ORDER BY server_id,name",
      )
      .all()
      .map((row) => ({ serverId: row.server_id, ref: markerRef(row.value) }))
      .filter((row) => row.ref);
  }
  /** Every ref a marker names. */
  markers() {
    return this.held().map((row) => row.ref);
  }
  /** The refs per server, one group for each server that holds a marker. */
  markerGroups() {
    const groups = new Map();
    for (const { serverId, ref } of this.held()) {
      if (!groups.has(serverId)) groups.set(serverId, []);
      groups.get(serverId).push(ref);
    }
    return [...groups.values()];
  }
}
