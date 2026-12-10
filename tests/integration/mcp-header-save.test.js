// Saving the headers of a central MCP server in vault mode (CentralMcpChanges with
// McpHeaderVault.seal/settle/forget): every value becomes a vault record before the
// store writes its marker, a save that cannot seal every header writes nothing, a
// replaced or dropped value's record goes, and a CLI find adopted with headers moves at
// once. Against the real vault daemon (unprivileged, temporary folders) and a real
// McpServerStore; no agents.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import express from "express";
import { AuditStore } from "../../server/features/audit/audit-store.js";
import { CentralMcpChanges } from "../../server/features/mcp-servers/central-changes.js";
import {
  headerMarker,
  isHeaderMarker,
  markerRef,
} from "../../server/features/mcp-servers/mcp-header-markers.js";
import { McpHeaderVault } from "../../server/features/mcp-servers/mcp-header-vault.js";
import { McpServerStore } from "../../server/features/mcp-servers/mcp-server-store.js";
import { codedError } from "../../server/features/ssh/ssh-agent-shared.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { registerResponses } from "../../server/http/responses.js";
import { mcpServerRoutes } from "../../server/http/routes/mcp-servers.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";
import { dataFolder } from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const url = "http://127.0.0.1:9421/mcp";
const otherUrl = "http://127.0.0.1:9422/mcp";
const firstValue = "plain-words-for-alpha";
const secondValue = "plain-words-for-beta";
const thirdValue = "plain-words-for-gamma";
const fourthValue = "plain-words-for-delta";

/**
 * A store, McpHeaderVault on the real daemon (or the file backend with `file`) and
 * CentralMcpChanges without agents. `wrap(v)` may replace the token backend.
 */
async function setup(t, { file = false, wrap } = {}) {
  const dataDir = dataFolder(t, "ap-mhs-");
  const store = new McpServerStore({ dataDir, pathEnv: "/fake/bin" });
  t.after(() => store.close());
  const v = file ? null : await startTokenVault(t, vault);
  const tokens = file ? createFileTokenBackend() : wrap ? wrap(v) : v.backend;
  const headerVault = new McpHeaderVault({
    servers: store,
    tokens,
    forwarderSocket: v?.forwarderSocket ?? null,
    log: { warn() {} },
  });
  const changes = new CentralMcpChanges({ servers: store, headers: () => headerVault });
  const rawRow = (id, name) =>
    store.db
      .prepare(
        "SELECT value FROM server_secrets WHERE server_id=? AND kind='header' AND name=?",
      )
      .get(id, name)?.value;
  const rowCount = () =>
    store.db.prepare("SELECT COUNT(*) n FROM server_secrets").get().n +
    store.db.prepare("SELECT COUNT(*) n FROM servers").get().n;
  const dbFileBytes = () => {
    const folder = path.join(dataDir, "mcp-servers");
    return Buffer.concat(
      fs
        .readdirSync(folder)
        .filter((name) => name.startsWith("servers.sqlite"))
        .map((name) => fs.readFileSync(path.join(folder, name))),
    );
  };
  const records = async () =>
    (await v.backend.list()).filter((r) => r.kind === "mcp-header").map((r) => r.ref);
  return {
    dataDir,
    store,
    v,
    headerVault,
    changes,
    rawRow,
    rowCount,
    dbFileBytes,
    records,
  };
}

const create = (changes, headers, extra = {}) =>
  changes.create({ name: "alpha", transport: "http", url, headers, ...extra });

test("a new header server is sealed before it is stored", async (t) => {
  const { changes, rawRow, dbFileBytes, headerVault, records, store } = await setup(t);
  const server = await create(changes, { "X-Alpha": firstValue });
  const ref = markerRef(rawRow(server.id, "X-Alpha"));
  assert.ok(ref);
  assert.deepEqual(await records(), [ref]);
  // The value never reached the store's pages or WAL.
  assert.ok(!dbFileBytes().includes(firstValue));
  assert.deepEqual(headerVault.storage(store.get(server.id)), {
    headerStorage: "vault",
    headerFileReason: null,
  });
  assert.deepEqual(server.headerNames, ["X-Alpha"]);
});

test("a save that cannot seal every header writes nothing", async (t) => {
  let stored = 0;
  let limit = Infinity;
  const s = await setup(t, {
    wrap: (v) =>
      Object.assign(Object.create(v.backend), {
        async put(binding, secret) {
          if (stored >= limit)
            throw Object.assign(codedError("SSH_VAULT_REFUSED"), { reason: "limit" });
          stored += 1;
          return v.backend.put(binding, secret);
        },
        async remove(ref) {
          stored -= 1;
          return v.backend.remove(ref);
        },
      }),
  });
  const server = await create(s.changes, { "X-Alpha": firstValue });
  const alphaRef = markerRef(s.rawRow(server.id, "X-Alpha"));
  // A full vault: one new record fits, the second is refused.
  limit = 2;
  await assert.rejects(
    s.changes.update(server.id, {
      revision: server.revision,
      headers: { "X-Beta": secondValue, "X-Gamma": thirdValue },
    }),
    { status: 409, code: "MCP_HEADERS_VAULT_FULL" },
  );
  assert.deepEqual(s.headerVault.rows.refsOf(server.id), { "X-Alpha": alphaRef });
  assert.equal(s.store.get(server.id).revision, server.revision);
  assert.deepEqual(await s.records(), [alphaRef]);
  // A vault that does not answer: 503 and nothing stored.
  limit = Infinity;
  const before = s.rowCount();
  await s.v.stop();
  await assert.rejects(
    s.changes.create({
      name: "beta",
      transport: "http",
      url,
      headers: { "X-Beta": secondValue },
    }),
    { status: 503, code: "SSH_VAULT_UNREACHABLE" },
  );
  await assert.rejects(
    s.changes.update(server.id, {
      revision: server.revision,
      headers: { "X-Alpha": fourthValue },
    }),
    { status: 503 },
  );
  assert.equal(s.rowCount(), before);
  assert.equal(s.rawRow(server.id, "X-Alpha"), headerMarker(alphaRef));
});

test("a server not yet in a full vault stays a file", async (t) => {
  const s = await setup(t, {
    wrap: (v) =>
      Object.assign(Object.create(v.backend), {
        async put() {
          throw Object.assign(codedError("SSH_VAULT_REFUSED"), { reason: "limit" });
        },
      }),
  });
  const server = await create(s.changes, { "X-Alpha": firstValue });
  assert.equal(s.rawRow(server.id, "X-Alpha"), firstValue);
  assert.deepEqual(s.headerVault.storage(s.store.get(server.id)), {
    headerStorage: "file",
    headerFileReason: "vault-full",
  });
});

// Long enough for overflow pages, which split it: a copy is any piece of it.
const longValue = `${"plain-words-for-omega-".repeat(300)}end`;
const holdsLong = (bytes) => bytes.includes("plain-words-for-omega-");

test("a sealing save, a delete and an OAuth switch leave no plaintext copy", async (t) => {
  let full = true;
  const s = await setup(t, {
    wrap: (v) =>
      Object.assign(Object.create(v.backend), {
        async put(binding, secret) {
          if (full)
            throw Object.assign(codedError("SSH_VAULT_REFUSED"), { reason: "limit" });
          return v.backend.put(binding, secret);
        },
      }),
  });
  // A full vault left the server a file; the next save seals the stored value.
  const server = await create(s.changes, { "X-Alpha": longValue });
  assert.equal(s.rawRow(server.id, "X-Alpha"), longValue);
  assert.ok(holdsLong(s.dbFileBytes()));
  full = false;
  await s.changes.update(server.id, { revision: server.revision, name: "renamed" });
  assert.ok(markerRef(s.rawRow(server.id, "X-Alpha")));
  assert.ok(!holdsLong(s.dbFileBytes()));
  // A half-moved server (a marker beside a plaintext row): deleting it and switching
  // it to OAuth erase the plaintext row too.
  for (const change of ["remove", "oauth"]) {
    const half = await s.changes.create({
      name: `half-${change}`,
      transport: "http",
      url,
      headers: { "X-Alpha": firstValue, "X-Beta": secondValue },
    });
    s.store.db
      .prepare(
        "UPDATE server_secrets SET value=? WHERE server_id=? AND kind='header' AND name=?",
      )
      .run(longValue, half.id, "X-Beta");
    assert.ok(holdsLong(s.dbFileBytes()));
    if (change === "remove") await s.changes.remove(half.id);
    else await s.changes.update(half.id, { revision: half.revision, auth: "oauth" });
    assert.ok(!holdsLong(s.dbFileBytes()), change);
  }
});

test("a save that moves stored plaintext names the server to onSaved", async (t) => {
  let full = true;
  const s = await setup(t, {
    wrap: (v) =>
      Object.assign(Object.create(v.backend), {
        async put(binding, secret) {
          if (full)
            throw Object.assign(codedError("SSH_VAULT_REFUSED"), { reason: "limit" });
          return v.backend.put(binding, secret);
        },
      }),
  });
  const saved = [];
  s.changes.onSaved = async (moved) => saved.push(moved ?? []);
  const server = await create(s.changes, { "X-Alpha": firstValue });
  full = false;
  const { server: renamed } = await s.changes.update(server.id, {
    revision: server.revision,
    name: "renamed",
  });
  // A save of a server already in the vault moves nothing.
  await s.changes.update(server.id, {
    revision: renamed.revision,
    headers: { "X-Alpha": secondValue },
  });
  assert.deepEqual(saved, [[], [server.id], []]);
});

test("a sealing save cleans the first-sharing copies once the store took it", async (t) => {
  const s = await setup(t);
  const cleaned = [];
  s.headerVault.cleanCopies = (values) => cleaned.push([...values].sort());
  // A store that refuses the save: the values did not move, no copy changes.
  await assert.rejects(
    s.changes.sealed(
      null,
      { name: "alpha", transport: "http", url, headers: { "X-Alpha": firstValue } },
      async () => {
        throw new Error("refused");
      },
    ),
  );
  assert.deepEqual(cleaned, []);
  const server = await create(s.changes, { "X-Alpha": firstValue });
  assert.deepEqual(cleaned, [[firstValue]]);
  // A change of the other header moves only its value; the kept marker is not a value.
  const { server: changed } = await s.changes.update(server.id, {
    revision: server.revision,
    headers: { "X-Beta": secondValue },
  });
  assert.deepEqual(cleaned, [[firstValue], [secondValue]]);
  // A save without header values cleans nothing.
  await s.changes.update(server.id, { revision: changed.revision, name: "renamed" });
  assert.equal(cleaned.length, 2);
});

test("a file-mode save cleans no copy", async (t) => {
  const s = await setup(t, { file: true });
  s.headerVault.cleanCopies = () => assert.fail("file mode cleans no copy");
  await create(s.changes, { "X-Alpha": firstValue });
});

test("changing one header replaces only its record", async (t) => {
  const s = await setup(t);
  const server = await create(s.changes, {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  const old = s.headerVault.rows.refsOf(server.id);
  const { server: saved } = await s.changes.update(server.id, {
    revision: server.revision,
    headers: { "X-Alpha": thirdValue },
  });
  const now = s.headerVault.rows.refsOf(server.id);
  assert.notEqual(now["X-Alpha"], old["X-Alpha"]);
  assert.equal(now["X-Beta"], old["X-Beta"]);
  assert.deepEqual((await s.records()).sort(), Object.values(now).sort());
  assert.deepEqual(saved.headerNames, ["X-Alpha", "X-Beta"]);
  // A save without headers keeps every marker and record.
  await s.changes.update(server.id, { revision: saved.revision, name: "renamed" });
  assert.deepEqual(s.headerVault.rows.refsOf(server.id), now);
  assert.deepEqual((await s.records()).sort(), Object.values(now).sort());
  // Dropping one header drops its record.
  await s.changes.update(server.id, {
    revision: saved.revision + 1,
    headers: { "X-Beta": null },
  });
  assert.deepEqual(s.headerVault.rows.refsOf(server.id), { "X-Alpha": now["X-Alpha"] });
  assert.deepEqual(await s.records(), [now["X-Alpha"]]);
});

test("a new origin needs every header again", async (t) => {
  const s = await setup(t);
  const server = await create(s.changes, {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  const old = Object.values(s.headerVault.rows.refsOf(server.id));
  await assert.rejects(
    s.changes.update(server.id, { revision: server.revision, url: otherUrl }),
    { status: 409, code: "MCP_HEADERS_REENTER" },
  );
  await assert.rejects(
    s.changes.update(server.id, {
      revision: server.revision,
      url: otherUrl,
      headers: { "X-Alpha": thirdValue },
    }),
    { status: 409, code: "MCP_HEADERS_REENTER" },
  );
  assert.deepEqual((await s.records()).sort(), [...old].sort());
  await s.changes.update(server.id, {
    revision: server.revision,
    url: otherUrl,
    headers: { "X-Alpha": thirdValue, "X-Beta": fourthValue },
  });
  const now = Object.values(s.headerVault.rows.refsOf(server.id));
  assert.equal(now.length, 2);
  assert.ok(now.every((ref) => !old.includes(ref)));
  assert.deepEqual((await s.records()).sort(), [...now].sort());
  const target = await s.headerVault.target(server.id);
  assert.equal(target.origin, new URL(otherUrl).origin);
  // Dropping every stored header under a new origin needs nothing again.
  const latest = s.store.get(server.id);
  await s.changes.update(server.id, {
    revision: latest.revision,
    url,
    headers: { "X-Alpha": null, "X-Beta": null },
  });
  assert.deepEqual(s.store.get(server.id).headerNames, []);
  assert.deepEqual(await s.records(), []);
});

test("leaving the vault's rules needs every header again", async (t) => {
  const s = await setup(t);
  const server = await create(s.changes, {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  await assert.rejects(
    s.changes.update(server.id, {
      revision: server.revision,
      headers: { "X-Alpha": "é" },
    }),
    { status: 409, code: "MCP_HEADERS_REENTER" },
  );
  assert.equal(Object.keys(s.headerVault.rows.refsOf(server.id)).length, 2);
  await s.changes.update(server.id, {
    revision: server.revision,
    headers: { "X-Alpha": "é", "X-Beta": secondValue },
  });
  assert.deepEqual(s.headerVault.rows.refsOf(server.id), {});
  assert.deepEqual(s.store.secrets(server.id).headers, {
    "X-Alpha": "é",
    "X-Beta": secondValue,
  });
  assert.deepEqual(s.headerVault.storage(s.store.get(server.id)), {
    headerStorage: "file",
    headerFileReason: "outside-limits",
  });
  assert.deepEqual(await s.records(), []);
});

test("switching to OAuth and deleting drop the records", async (t) => {
  const s = await setup(t);
  const server = await create(s.changes, { "X-Alpha": firstValue });
  const other = await s.changes.create({
    name: "beta",
    transport: "http",
    url,
    headers: { "X-Beta": secondValue },
  });
  const otherRef = s.headerVault.rows.refsOf(other.id)["X-Beta"];
  await s.changes.update(server.id, { revision: server.revision, auth: "oauth" });
  assert.deepEqual(s.store.get(server.id).headerNames, []);
  assert.deepEqual(await s.records(), [otherRef]);
  await s.changes.remove(other.id);
  assert.deepEqual(await s.records(), []);
});

test("marker-shaped input is refused", async (t) => {
  for (const file of [false, true]) {
    const s = await setup(t, { file });
    const marker = headerMarker("0b7c1f4e-1111-4a2b-8c3d-000000000001");
    await assert.rejects(create(s.changes, { "X-Alpha": marker }), { status: 400 });
    // A malformed marker is refused as well.
    await assert.rejects(create(s.changes, { "X-Alpha": `${marker}x` }), {
      status: 400,
    });
    const server = await create(s.changes, { "X-Alpha": firstValue });
    await assert.rejects(
      s.changes.update(server.id, {
        revision: server.revision,
        headers: { "X-Beta": marker },
      }),
      { status: 400 },
    );
    assert.deepEqual(s.store.get(server.id).headerNames, ["X-Alpha"]);
  }
});

test("file mode saves plaintext unchanged", async (t) => {
  const s = await setup(t, { file: true });
  const server = await create(s.changes, { "X-Alpha": firstValue });
  assert.equal(s.rawRow(server.id, "X-Alpha"), firstValue);
  await s.changes.update(server.id, {
    revision: server.revision,
    url: otherUrl,
    headers: { "X-Beta": secondValue },
  });
  assert.deepEqual(s.store.secrets(server.id).headers, {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  assert.deepEqual(s.headerVault.storage(s.store.get(server.id)), {
    headerStorage: null,
    headerFileReason: null,
  });
});

test("file mode beside markers needs every header again", async (t) => {
  const s = await setup(t, { file: true });
  const server = await create(s.changes, {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  // Markers as a restored vault-mode backup leaves them.
  const mark = (name, n) =>
    s.store.db
      .prepare(
        "UPDATE server_secrets SET value=? WHERE server_id=? AND kind='header' AND name=?",
      )
      .run(headerMarker(`0b7c1f4e-1111-4a2b-8c3d-00000000000${n}`), server.id, name);
  mark("X-Alpha", 1);
  mark("X-Beta", 2);
  const markers = {
    "X-Alpha": s.rawRow(server.id, "X-Alpha"),
    "X-Beta": s.rawRow(server.id, "X-Beta"),
  };
  await assert.rejects(
    s.changes.update(server.id, {
      revision: server.revision,
      headers: { "X-Alpha": thirdValue },
    }),
    { status: 409, code: "MCP_HEADERS_REENTER" },
  );
  await assert.rejects(
    s.changes.update(server.id, {
      revision: server.revision,
      headers: { "X-Gamma": thirdValue },
    }),
    { status: 409, code: "MCP_HEADERS_REENTER" },
  );
  assert.equal(s.rawRow(server.id, "X-Alpha"), markers["X-Alpha"]);
  assert.equal(s.rawRow(server.id, "X-Gamma"), undefined);
  assert.equal(s.store.get(server.id).revision, server.revision);
  // A save that leaves only markers is stored; one with every header is plaintext.
  const { server: renamed } = await s.changes.update(server.id, {
    revision: server.revision,
    name: "renamed",
  });
  await s.changes.update(server.id, {
    revision: renamed.revision,
    headers: { "X-Alpha": thirdValue, "X-Beta": fourthValue },
  });
  assert.deepEqual(s.store.secrets(server.id).headers, {
    "X-Alpha": thirdValue,
    "X-Beta": fourthValue,
  });
  assert.equal(s.headerVault.vaulted(server.id), false);
  // A server with a marker beside a stored plaintext row is refused even for a rename.
  mark("X-Alpha", 3);
  const latest = s.store.get(server.id);
  await assert.rejects(
    s.changes.update(server.id, { revision: latest.revision, name: "again" }),
    { status: 409, code: "MCP_HEADERS_REENTER" },
  );
});

// POST /api/mcp-servers/cli-finds/adopt over `cliMcp` (adoption stores the found
// values as plaintext, as cli-adoption.js does); answers the response and the audit.
async function adoptThroughRoute(t, s, reconcileAll) {
  const cliMcp = {
    adopt() {
      const server = s.store.create({
        name: "found",
        transport: "http",
        url,
        headers: { Authorization: firstValue },
      });
      return { adopted: [{ ...server, clis: ["claude"] }], failed: [] };
    },
    reconcileAll,
  };
  const audit = new AuditStore({ dataDir: s.dataDir });
  t.after(() => audit.close());
  const application = express();
  application.use(express.json());
  application.use(
    "/api",
    mcpServerRoutes({
      audit,
      mcpServers: s.store,
      mcpServerChanges: s.changes,
      mcpHeaderVault: s.headerVault,
      cliMcp,
    }),
  );
  registerResponses(application);
  const listening = await new Promise((resolve) => {
    const server = application.listen(0, "127.0.0.1", () => resolve(server));
  });
  t.after(() => listening.close());
  const response = await fetch(
    `http://127.0.0.1:${listening.address().port}/api/mcp-servers/cli-finds/adopt`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    },
  );
  return { response, audit };
}

test("an adopted find moves at once", async (t) => {
  const s = await setup(t);
  const reconciled = [];
  const { response } = await adoptThroughRoute(t, s, async (moved) => {
    reconciled.push(s.headerVault.vaulted(s.store.list()[0].id), moved);
  });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.ok(!body.includes(firstValue));
  const [found] = s.store.list();
  assert.ok(isHeaderMarker(s.rawRow(found.id, "Authorization")));
  // The moved server's managed CLI profiles follow (cli-bindings.js reconcileAll).
  assert.deepEqual(reconciled, [true, [found.id]]);
  assert.deepEqual(await s.records(), Object.values(s.headerVault.rows.refsOf(found.id)));
});

test("an adoption is audited even when the CLIs cannot be written afterwards", async (t) => {
  const s = await setup(t);
  const warn = t.mock.method(console, "warn", () => {});
  const { response, audit } = await adoptThroughRoute(t, s, async () => {
    throw Object.assign(new Error("plain-words-for-failure"), { code: "EIO" });
  });
  assert.equal(response.status, 200);
  const [found] = s.store.list();
  assert.ok(isHeaderMarker(s.rawRow(found.id, "Authorization")));
  const { events } = audit.list({ action: "mcp.created" });
  assert.deepEqual(
    events.map((event) => [event.resourceId, event.details.adopted]),
    [[found.id, true]],
  );
  const lines = warn.mock.calls.map((call) => String(call.arguments[0]));
  assert.ok(
    lines.includes(
      "MCP servers for the CLIs could not be written after an adoption (EIO).",
    ),
  );
  assert.ok(!lines.some((line) => line.includes("plain-words")));
});
