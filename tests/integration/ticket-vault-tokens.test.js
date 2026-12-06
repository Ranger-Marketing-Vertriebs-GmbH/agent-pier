// Plane API keys of ticket connections through the token backend seam: files in file
// mode as before, markers and requests through the vault's forwarder in vault mode.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { TicketService } from "../../server/features/tickets/ticket-service.js";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";
import { validRef } from "../../server/features/ssh/vault-token-wire.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const KEY = `plane_api_${randomUUID()}`;
const KEY2 = `plane_api_${randomUUID()}`;
const PROJECTS = "/api/v1/workspaces/acme/projects/";
const PLACEMENT = { in: "header", name: "x-api-key", prefix: "" };

// A fake Plane answering the projects list; `handler` overrides the answer.
function startPlane(t, handler) {
  return startDestination(
    t,
    handler ??
      ((req, res) => {
        if (!req.url.startsWith(PROJECTS)) {
          res.statusCode = 404;
          return res.end("{}");
        }
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ results: [] }));
      }),
  );
}

function setup(t, tokens) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-ticket-vault-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new TicketStore({ dataDir, ...(tokens ? { tokens } : {}) });
  const signals = [];
  const service = new TicketService({
    store,
    memory: {
      project() {
        throw Object.assign(new Error("missing"), { status: 404 });
      },
    },
    live: () => ({ invalidate: (topic) => signals.push(topic) }),
  });
  const secretFile = (id) => path.join(dataDir, "ticket-source-secrets", `${id}.json`);
  const readSecret = (id) => JSON.parse(fs.readFileSync(secretFile(id), "utf8"));
  const sourcesFile = path.join(dataDir, "ticket-sources.json");
  const sourcesText = () => fs.readFileSync(sourcesFile, "utf8");
  // A folder in the place of ticket-sources.json fails the store's save.
  const blockSave = () => {
    fs.rmSync(sourcesFile, { force: true });
    fs.mkdirSync(sourcesFile);
    fs.writeFileSync(path.join(sourcesFile, "keep"), "");
  };
  const unblockSave = () => fs.rmSync(sourcesFile, { recursive: true, force: true });
  return {
    dataDir,
    store,
    service,
    signals,
    secretFile,
    readSecret,
    sourcesText,
    blockSave,
    unblockSave,
  };
}

const input = (baseUrl, token = KEY) => ({
  name: "Plane",
  baseUrl,
  workspaceSlug: "acme",
  token,
});

const readRecord = (v, ref) => JSON.parse(fs.readFileSync(v.tokenFile(ref), "utf8"));

test("file mode: the key is a file and travels as X-API-Key", async (t) => {
  const plane = await startPlane(t);
  const f = setup(t);
  const connection = await f.service.createConnection(input(plane.origin));
  assert.equal(connection.hasSecret, true);
  assert.deepEqual(f.readSecret(connection.id), { token: KEY });
  assert.equal(f.store.marker(connection.id), null);
  assert.deepEqual(f.store.credential(connection.id), { token: KEY });
  assert.deepEqual(await f.service.planeProjects(connection.id), []);
  assert.equal(plane.requests[0].headers["x-api-key"], KEY);
  assert.ok(f.signals.includes("tickets.connections"));
  const updated = await f.service.updateConnection(connection.id, { token: KEY2 });
  assert.equal(updated.hasSecret, true);
  assert.deepEqual(f.readSecret(connection.id), { token: KEY2 });
  await f.service.removeConnection(connection.id);
  assert.equal(fs.existsSync(f.secretFile(connection.id)), false);
});

test("vault mode: create stores a marker, no plaintext, and requests pass through the vault", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  const connection = await f.service.createConnection(input(plane.origin));
  assert.equal(connection.hasSecret, true);
  const ref = f.store.marker(connection.id);
  assert.ok(validRef(ref));
  assert.deepEqual(f.readSecret(connection.id), { vaultRef: ref });
  assert.equal(f.store.token(connection.id), null);
  assert.deepEqual(f.store.credential(connection.id), { ref });
  assert.equal(fs.readFileSync(f.secretFile(connection.id), "utf8").includes(KEY), false);
  assert.equal(f.sourcesText().includes(KEY), false);
  assert.deepEqual(await f.service.planeProjects(connection.id), []);
  assert.equal(plane.requests.length, 1);
  assert.equal(plane.requests[0].headers["x-api-key"], KEY);
  const record = readRecord(v, ref);
  assert.equal(record.kind, "plane");
  assert.equal(record.origin, plane.origin);
  assert.deepEqual(record.placement, PLACEMENT);
  assert.ok(f.signals.includes("tickets.connections"));
});

test("vault mode: a replaced key gets a new ref and the old record goes", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  const { id } = await f.service.createConnection(input(plane.origin));
  const old = f.store.marker(id);
  // An update without a key leaves the vault as it is.
  await f.service.updateConnection(id, { name: "Renamed" });
  assert.equal(f.store.marker(id), old);
  assert.ok(fs.existsSync(v.tokenFile(old)));
  const updated = await f.service.updateConnection(id, { token: KEY2 });
  assert.equal(updated.hasSecret, true);
  const ref = f.store.marker(id);
  assert.ok(validRef(ref));
  assert.notEqual(ref, old);
  assert.deepEqual(f.readSecret(id), { vaultRef: ref });
  assert.equal(fs.existsSync(v.tokenFile(old)), false);
  assert.deepEqual(
    (await v.backend.list()).map((entry) => entry.ref),
    [ref],
  );
  await f.service.planeProjects(id);
  assert.equal(plane.requests.at(-1).headers["x-api-key"], KEY2);
});

test("vault mode: a new origin without a key is refused and the vault is untouched", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  const { id } = await f.service.createConnection(input(plane.origin));
  const ref = f.store.marker(id);
  f.signals.length = 0;
  await assert.rejects(
    f.service.updateConnection(id, { baseUrl: "https://other.example" }),
    { status: 400 },
  );
  assert.deepEqual(f.signals, []);
  assert.equal(f.store.connection(id).baseUrl, plane.origin);
  assert.deepEqual(f.readSecret(id), { vaultRef: ref });
  assert.deepEqual(
    (await v.backend.list()).map((entry) => entry.ref),
    [ref],
  );
  assert.equal(readRecord(v, ref).origin, plane.origin);
});

test("vault mode: removing a connection removes its record", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  const { id } = await f.service.createConnection(input(plane.origin));
  const ref = f.store.marker(id);
  f.signals.length = 0;
  await f.service.removeConnection(id);
  assert.ok(f.signals.includes("tickets.connections"));
  assert.equal(fs.existsSync(f.secretFile(id)), false);
  assert.equal(fs.existsSync(v.tokenFile(ref)), false);
  assert.deepEqual(await v.backend.list(), []);
  assert.deepEqual(f.store.listConnections(), []);
});

test("vault mode: a failed store write removes the record it put", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  f.blockSave();
  await assert.rejects(f.service.createConnection(input(plane.origin)), {
    code: "EISDIR",
  });
  f.unblockSave();
  assert.deepEqual(await v.backend.list(), []);
  assert.deepEqual(f.store.listConnections(), []);
  assert.deepEqual(fs.readdirSync(path.join(f.dataDir, "ticket-source-secrets")), []);
  assert.deepEqual(f.signals, []);
});

test("vault mode: a replaced key the store did not take is removed again", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  const { id } = await f.service.createConnection(input(plane.origin));
  const old = f.store.marker(id);
  // The connection goes while the new key is on its way to the vault.
  const update = f.service.updateConnection(id, { token: KEY2 });
  await f.service.removeConnection(id);
  await assert.rejects(update, { status: 404 });
  assert.deepEqual(await v.backend.list(), []);
  assert.equal(fs.existsSync(v.tokenFile(old)), false);
  // A secret file written before the save failed keeps naming the new record.
  const second = await f.service.createConnection(input(plane.origin));
  const before = f.store.marker(second.id);
  f.blockSave();
  await assert.rejects(f.service.updateConnection(second.id, { token: KEY2 }), {
    code: "EISDIR",
  });
  f.unblockSave();
  const ref = f.store.marker(second.id);
  assert.notEqual(ref, before);
  const held = (await v.backend.list()).map((entry) => entry.ref);
  assert.ok(held.includes(ref));
  assert.equal(f.store.connection(second.id).hasSecret, true);
});

test("a key put for an origin the connection left meanwhile is refused", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const moved = await startPlane(t);
  const f = setup(t, v.backend);
  const { id } = await f.service.createConnection(input(plane.origin));
  // The first put waits until the second update has finished.
  const put = v.backend.put;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let calls = 0;
  v.backend.put = async (...args) => {
    calls += 1;
    if (calls === 1) await gate;
    return put(...args);
  };
  const KEY3 = `plane_api_${randomUUID()}`;
  const first = f.service.updateConnection(id, { token: KEY3 });
  await f.service.updateConnection(id, { baseUrl: moved.origin, token: KEY2 });
  const ref = f.store.marker(id);
  release();
  await assert.rejects(first, { status: 409 });
  assert.equal(f.store.connection(id).baseUrl, moved.origin);
  assert.equal(f.store.marker(id), ref);
  assert.deepEqual(
    (await v.backend.list()).map((entry) => entry.ref),
    [ref],
  );
  assert.equal(readRecord(v, ref).origin, moved.origin);
  await f.service.planeProjects(id);
  assert.equal(moved.requests.at(-1).headers["x-api-key"], KEY2);
  assert.equal(plane.requests.length, 0);
});

test("a marker whose ref the vault lacks reads as no key", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  const { id } = await f.service.createConnection(input(plane.origin));
  const ref = f.store.marker(id);
  fs.rmSync(v.tokenFile(ref));
  assert.deepEqual(await v.backend.list(), []);
  assert.equal(f.store.connection(id).hasSecret, false);
  assert.equal(f.store.credential(id), null);
  await assert.rejects(f.service.planeProjects(id), { code: "notConnected" });
  assert.equal(plane.requests.length, 0);
  // The marker stays: the reconciliation, not a read, decides about it.
  assert.deepEqual(f.readSecret(id), { vaultRef: ref });
});

test("an unreachable vault keeps hasSecret and fails as unreachable", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  const { id } = await f.service.createConnection(input(plane.origin));
  const ref = f.store.marker(id);
  await v.stop();
  assert.equal(f.store.connection(id).hasSecret, true);
  await assert.rejects(f.service.planeProjects(id), { code: "unreachable" });
  assert.deepEqual(f.readSecret(id), { vaultRef: ref });
  assert.equal(plane.requests.length, 0);
  // A new key is not written as a file while the vault does not answer.
  await assert.rejects(f.service.updateConnection(id, { token: KEY2 }), {
    status: 503,
  });
  assert.deepEqual(f.readSecret(id), { vaultRef: ref });
  await assert.rejects(f.service.createConnection(input(plane.origin)), {
    status: 503,
  });
  assert.equal(f.store.listConnections().length, 1);
});

test("a marker the backend cannot reach through a forwarder fails as unreachable", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  const { id } = await f.service.createConnection(input(plane.origin));
  const requests = plane.requests.length;
  f.store.tokens = Object.assign(Object.create(v.backend), {
    holds: () => true,
    access() {
      throw new TypeError("The vault serves no forwarder");
    },
  });
  await assert.rejects(f.service.planeProjects(id), {
    name: "TicketSourceError",
    code: "unreachable",
  });
  assert.equal(plane.requests.length, requests);
});

test("a key outside the vault's limits stays a file in vault mode", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const f = setup(t, v.backend);
  const { id, hasSecret } = await f.service.createConnection(
    input(plane.origin, "schlüssel"),
  );
  assert.equal(hasSecret, true);
  assert.deepEqual(f.readSecret(id), { token: "schlüssel" });
  assert.deepEqual(await v.backend.list(), []);
  assert.deepEqual(f.store.credential(id), { token: "schlüssel" });
});

test("a redirect of the tracker is an error in vault mode", async (t) => {
  const v = await startTokenVault(t, vault);
  const elsewhere = await startPlane(t);
  const plane = await startPlane(t, (_req, res) => {
    res.statusCode = 302;
    res.setHeader("Location", `${elsewhere.origin}${PROJECTS}`);
    res.end();
  });
  const f = setup(t, v.backend);
  const { id } = await f.service.createConnection(input(plane.origin));
  await assert.rejects(f.service.planeProjects(id), { code: "unreachable" });
  assert.equal(plane.requests.length, 1);
  assert.equal(elsewhere.requests.length, 0);
});

test("no error of the service carries the key", async (t) => {
  const v = await startTokenVault(t, vault);
  // A tracker that echoes the key it was sent in a failure.
  const plane = await startPlane(t, (req, res) => {
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ detail: `bad key ${req.headers["x-api-key"]}` }));
  });
  const f = setup(t, v.backend);
  const errors = [];
  const collect = (promise) =>
    promise.then(
      () => assert.fail("expected a rejection"),
      (error) => errors.push(error),
    );
  const { id } = await f.service.createConnection(input(plane.origin));
  await collect(f.service.planeProjects(id));
  assert.equal(errors[0].code, "unauthorized");
  assert.equal(plane.requests[0].headers["x-api-key"], KEY);
  await collect(
    f.service.createConnection({ ...input(plane.origin), workspaceSlug: "../x" }),
  );
  await collect(f.service.updateConnection(id, { token: `${KEY}\n` }));
  f.blockSave();
  await collect(f.service.createConnection(input(plane.origin)));
  f.unblockSave();
  await v.stop();
  await collect(f.service.planeProjects(id));
  await collect(f.service.updateConnection(id, { token: KEY }));
  await collect(f.service.createConnection(input(plane.origin)));
  assert.equal(errors.length, 7);
  for (const error of errors) {
    const text = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    assert.equal(text.includes(KEY), false, error.message);
  }
  assert.equal(v.log().includes(KEY), false);
});
