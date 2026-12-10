// McpHeaderVault (server/features/mcp-servers/mcp-header-vault.js): the header values of
// MCP servers move into the key vault as a whole server or not at all, read back as a
// target for the proxy and a storage line for the owner, and take part in the start's
// reconciliation and take-in. Against the real vault daemon (unprivileged, temporary
// folders) and a real McpServerStore on a temporary data folder.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { McpHeaderVault } from "../../server/features/mcp-servers/mcp-header-vault.js";
import {
  headerMarker,
  markerRef,
} from "../../server/features/mcp-servers/mcp-header-markers.js";
import { McpServerStore } from "../../server/features/mcp-servers/mcp-server-store.js";
import { codedError } from "../../server/features/ssh/ssh-agent-shared.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { reconcileTokens } from "../../server/features/ssh/vault-token-move.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import {
  keepAccessProtocol,
  startTokenVault,
} from "../helpers/vault-token-backend-fixture.js";
import { dataFolder } from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const url = "http://127.0.0.1:9411/mcp";
const firstValue = "plain-words-for-alpha";
const secondValue = "plain-words-for-beta";
const thirdValue = "plain-words-for-gamma";
const silent = { warn() {}, info() {}, error() {} };

/** A store with one header server, the vault daemon and McpHeaderVault on both. */
async function setup(t, { tokens: wrap, headers } = {}) {
  const dataDir = dataFolder(t, "ap-mhv-");
  const store = new McpServerStore({ dataDir, pathEnv: "/fake/bin" });
  t.after(() => store.close());
  const v = await startTokenVault(t, vault);
  const tokens = wrap ? wrap(v) : v.backend;
  const lines = [];
  const headerVault = new McpHeaderVault({
    servers: store,
    tokens,
    forwarderSocket: v.forwarderSocket,
    log: { warn: (line) => lines.push(line) },
  });
  const { id } = store.create({
    name: "docs",
    transport: "http",
    url,
    headers: headers ?? { "X-Alpha": firstValue, "X-Beta": secondValue },
  });
  const dbFileBytes = () => {
    const folder = path.join(dataDir, "mcp-servers");
    return Buffer.concat(
      fs
        .readdirSync(folder)
        .filter((name) => name.startsWith("servers.sqlite"))
        .map((name) => fs.readFileSync(path.join(folder, name))),
    );
  };
  return { store, v, tokens, vault: headerVault, id, lines, dbFileBytes };
}

const headerRecords = async (tokens) =>
  (await tokens.list()).filter((record) => record.kind === "mcp-header");

test("a header server moves whole", async (t) => {
  const { store, v, vault: headerVault, id, dbFileBytes } = await setup(t);
  assert.deepEqual(headerVault.storage(store.get(id)), {
    headerStorage: "file",
    headerFileReason: null,
  });
  const result = await headerVault.moveAll();
  assert.deepEqual(result.movedIds, [id]);
  assert.equal(result.moved, 1);
  assert.equal(result.left, 0);
  const refs = Object.values(headerVault.rows.refsOf(id));
  assert.equal(refs.length, 2);
  assert.deepEqual(headerVault.rows.plaintextOf(id), {});
  const listed = await v.backend.list();
  for (const ref of refs)
    assert.equal(listed.find((r) => r.ref === ref).kind, "mcp-header");
  const target = await headerVault.target(id);
  assert.deepEqual([...target.refs].sort(), [...refs].sort());
  assert.equal(target.origin, new URL(url).origin);
  assert.equal(target.socket, v.forwarderSocket);
  assert.equal(headerVault.vaulted(id), true);
  assert.deepEqual(headerVault.storage(store.get(id)), {
    headerStorage: "vault",
    headerFileReason: null,
  });
  const [decorated] = headerVault.decorate(store.list());
  assert.equal(decorated.headerStorage, "vault");
  assert.deepEqual(decorated.headerNames, ["X-Alpha", "X-Beta"]);
  // The values are in no page or WAL of the store.
  const bytes = dbFileBytes();
  assert.ok(!bytes.includes(firstValue));
  assert.ok(!bytes.includes(secondValue));
  // Each record is bound to the origin and its own header name.
  const placements = listed
    .filter((r) => refs.includes(r.ref))
    .map((r) => r.placement.name)
    .sort();
  assert.deepEqual(placements, ["x-alpha", "x-beta"]);
  // A second run finds nothing to move.
  assert.deepEqual((await headerVault.moveAll()).movedIds, []);
});

test("a failed put leaves the server whole", async (t) => {
  let puts = 0;
  const {
    v,
    vault: headerVault,
    id,
    lines,
  } = await setup(t, {
    tokens: (v) =>
      Object.assign(Object.create(v.backend), {
        async put(binding, secret) {
          const ref = await v.backend.put(binding, secret);
          // The vault stops answering right after the first record is stored.
          if (++puts === 1) await v.stop();
          return ref;
        },
      }),
  });
  const result = await headerVault.moveAll();
  assert.deepEqual(result.movedIds, []);
  assert.equal(result.left, 1);
  assert.equal(result.reason, "the key vault is not reachable");
  assert.deepEqual(headerVault.rows.plaintextOf(id), {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  assert.deepEqual(headerVault.rows.refsOf(id), {});
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes(firstValue));
  // The record put first is left in the vault; the start's reconciliation removes it.
  await v.restart();
  assert.equal((await headerRecords(v.backend)).length, 1);
  const { removed } = await reconcileTokens({
    backend: v.backend,
    adapters: [headerVault.tokenStore()],
    log: silent,
  });
  assert.equal(removed, 1);
  assert.deepEqual(await headerRecords(v.backend), []);
});

test("ineligible servers stay files with a reason", async (t) => {
  const { store, v, vault: headerVault, id } = await setup(t);
  const insecure = store.create({
    name: "insecure",
    transport: "http",
    url: "http://192.0.2.1/mcp",
    headers: { "X-Alpha": firstValue },
  });
  const many = store.create({
    name: "many",
    transport: "sse",
    url,
    headers: Object.fromEntries(
      Array.from({ length: 17 }, (_, i) => [`X-Header-${i}`, firstValue]),
    ),
  });
  const oauth = store.create({ name: "oauth", transport: "http", url, auth: "oauth" });
  const result = await headerVault.moveAll();
  assert.deepEqual(result.movedIds, [id]);
  assert.equal(result.left, 0);
  assert.deepEqual(headerVault.storage(store.get(insecure.id)), {
    headerStorage: "file",
    headerFileReason: "insecure-url",
  });
  assert.deepEqual(headerVault.storage(store.get(many.id)), {
    headerStorage: "file",
    headerFileReason: "outside-limits",
  });
  assert.deepEqual(headerVault.storage(store.get(oauth.id)), {
    headerStorage: null,
    headerFileReason: null,
  });
  assert.equal(await headerVault.moveServer(insecure.id), false);
  assert.equal(Object.keys(headerVault.rows.plaintextOf(many.id)).length, 17);
  assert.equal(await headerVault.target(insecure.id), null);
  // The counts' entries: a server outside the rules has no placement.
  const entries = headerVault.tokenStore().plaintext();
  assert.equal(entries.length, 18);
  assert.ok(entries.every((entry) => entry.placement === null));
  assert.equal((await headerRecords(v.backend)).length, 2);
});

test("a protocol 6 vault keeps header values as files with update-needed", async (t) => {
  const { store, v, vault: headerVault, id, lines } = await setup(t);
  // The daemon speaks protocol 9; the reply is read as a protocol 6 vault's.
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 6 };
  });
  keepAccessProtocol(t);
  const result = await headerVault.moveAll();
  assert.deepEqual(result.movedIds, []);
  assert.equal(
    result.reason,
    "the key vault takes no MCP header values yet (update-needed)",
  );
  assert.deepEqual(headerVault.storage(store.get(id)), {
    headerStorage: "file",
    headerFileReason: "update-needed",
  });
  assert.equal(Object.keys(headerVault.rows.plaintextOf(id)).length, 2);
  assert.equal(lines.length, 1);
  assert.deepEqual(await v.backend.list(), []);
});

test("a full vault leaves the server a file", async (t) => {
  // The vault holds at most two records (the daemon's limit is 2000): a counting
  // wrapper answers its `limit` refusal as the daemon does.
  let stored = 0;
  const {
    store,
    v,
    vault: headerVault,
    id,
  } = await setup(t, {
    tokens: (v) =>
      Object.assign(Object.create(v.backend), {
        async put(binding, secret) {
          if (stored >= 2)
            throw Object.assign(codedError("SSH_VAULT_REFUSED"), { reason: "limit" });
          stored += 1;
          return v.backend.put(binding, secret);
        },
        async remove(ref) {
          stored -= 1;
          return v.backend.remove(ref);
        },
      }),
    headers: { "X-Alpha": firstValue, "X-Beta": secondValue },
  });
  // "alpha" (one header) is tried before "docs" (two): one record fits for docs.
  const other = store.create({
    name: "alpha",
    transport: "http",
    url,
    headers: { "X-Gamma": thirdValue },
  });
  const result = await headerVault.moveAll();
  assert.deepEqual(result.movedIds, [other.id]);
  assert.equal(result.left, 1);
  assert.deepEqual(headerVault.storage(store.get(id)), {
    headerStorage: "file",
    headerFileReason: "vault-full",
  });
  assert.deepEqual(headerVault.rows.refsOf(id), {});
  assert.equal(Object.keys(headerVault.rows.plaintextOf(id)).length, 2);
  // The record docs got before the refusal is gone again.
  const records = await headerRecords(v.backend);
  assert.deepEqual(
    records.map((r) => r.ref),
    Object.values(headerVault.rows.refsOf(other.id)),
  );
  // Room again: the next try moves it and forgets the reason.
  stored = 0;
  assert.equal(await headerVault.moveServer(id), true);
  assert.equal(headerVault.storage(store.get(id)).headerStorage, "vault");
  assert.equal(headerVault.fullIds.has(id), false);
});

test("a removed record reads as missing", async (t) => {
  const { store, v, vault: headerVault, id } = await setup(t);
  await headerVault.moveAll();
  const [ref] = Object.values(headerVault.rows.refsOf(id));
  await v.backend.remove(ref);
  assert.equal(await headerVault.target(id), "missing");
  assert.deepEqual(headerVault.storage(store.get(id)), {
    headerStorage: "missing",
    headerFileReason: null,
  });
});

test("a record bound elsewhere reads as missing", async (t) => {
  const { vault: headerVault, id } = await setup(t);
  await headerVault.moveAll();
  // Another record under the marker's name: the binding no longer matches.
  const alpha = headerVault.rows.refsOf(id)["X-Alpha"];
  const beta = headerVault.rows.refsOf(id)["X-Beta"];
  headerVault.rows.servers.db
    .prepare("UPDATE server_secrets SET value=? WHERE server_id=? AND name=?")
    .run(headerMarker(beta), id, "X-Alpha");
  assert.equal(await headerVault.target(id), "missing");
  headerVault.rows.servers.db
    .prepare("UPDATE server_secrets SET value=? WHERE server_id=? AND name=?")
    .run(headerMarker(alpha), id, "X-Alpha");
  assert.equal(typeof (await headerVault.target(id)), "object");
});

test("file mode reads markers as missing and target as no-vault", async (t) => {
  const dataDir = dataFolder(t, "ap-mhv-file-");
  const store = new McpServerStore({ dataDir, pathEnv: "/fake/bin" });
  t.after(() => store.close());
  const headerVault = new McpHeaderVault({
    servers: store,
    tokens: createFileTokenBackend(),
    forwarderSocket: null,
    log: silent,
  });
  const { id } = store.create({
    name: "docs",
    transport: "http",
    url,
    headers: { "X-Alpha": firstValue },
  });
  const plainServer = store.create({
    name: "plain",
    transport: "http",
    url,
    headers: { "X-Beta": secondValue },
  });
  const ref = "0b7c1f4e-1111-4a2b-8c3d-000000000001";
  assert.equal(
    headerVault.rows.commit(id, { "X-Alpha": ref }, { "X-Alpha": firstValue }),
    true,
  );
  assert.equal(headerVault.vaulted(id), true);
  assert.equal(await headerVault.target(id), "no-vault");
  assert.deepEqual(headerVault.storage(store.get(id)), {
    headerStorage: "missing",
    headerFileReason: null,
  });
  assert.deepEqual(headerVault.storage(store.get(plainServer.id)), {
    headerStorage: null,
    headerFileReason: null,
  });
  assert.equal(await headerVault.target(plainServer.id), null);
  assert.deepEqual(await headerVault.moveAll(), {
    moved: 0,
    left: 0,
    reason: null,
    movedIds: [],
  });
  assert.equal(await headerVault.moveServer(plainServer.id), false);
});

test("a move hands the moved values to the copy cleanup, file mode none", async (t) => {
  const { store: servers, vault: headerVault, lines } = await setup(t);
  servers.create({
    name: "wiki",
    transport: "http",
    url,
    headers: { "X-G": thirdValue },
  });
  const cleaned = [];
  headerVault.cleanCopies = (values) => cleaned.push([...values].sort());
  // One sweep for the whole run, not one per server.
  assert.equal((await headerVault.moveAll()).moved, 2);
  assert.deepEqual(cleaned, [[firstValue, secondValue, thirdValue]]);
  // A cleanup that throws ends with a coded warning; the move stands.
  const other = await setup(t);
  other.vault.cleanCopies = () => {
    throw new Error(firstValue);
  };
  assert.equal((await other.vault.moveAll()).moved, 1);
  assert.deepEqual(other.lines, [
    "MCP header values could not be removed from first-sharing copies (ERROR).",
  ]);
  assert.deepEqual(lines, []);
  // File mode moves nothing and cleans nothing.
  const dataDir = dataFolder(t, "ap-mhv-copies-");
  const store = new McpServerStore({ dataDir, pathEnv: "/fake/bin" });
  t.after(() => store.close());
  const fileVault = new McpHeaderVault({
    servers: store,
    tokens: createFileTokenBackend(),
    log: silent,
  });
  fileVault.cleanCopies = () => assert.fail("file mode cleans no copy");
  store.create({ name: "docs", transport: "http", url, headers: { "X-A": firstValue } });
  assert.equal((await fileVault.moveAll()).moved, 0);
});

test("the adapter's take-in writes values back", async (t) => {
  const { store, vault: headerVault, id } = await setup(t);
  await headerVault.moveAll();
  const refs = headerVault.rows.refsOf(id);
  const adapter = headerVault.tokenStore();
  assert.equal(adapter.kind, "mcp-header");
  assert.deepEqual([...adapter.markers()].sort(), Object.values(refs).sort());
  assert.deepEqual(
    adapter.markerGroups().map((group) => [...group].sort()),
    [Object.values(refs).sort()],
  );
  assert.deepEqual(adapter.plaintext(), []);
  assert.equal(adapter.commit(), false);
  assert.equal(adapter.takeIn(refs["X-Alpha"], firstValue), true);
  assert.equal(adapter.takeIn(refs["X-Beta"], secondValue), true);
  assert.equal(adapter.takeIn(refs["X-Beta"], secondValue), false);
  assert.deepEqual(store.secrets(id).headers, {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  assert.equal(markerRef(headerMarker(refs["X-Alpha"])), refs["X-Alpha"]);
  const entries = adapter.plaintext();
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    id,
    origin: new URL(url).origin,
    placement: { in: "header", name: "x-alpha", prefix: "" },
    secret: firstValue,
  });
});
