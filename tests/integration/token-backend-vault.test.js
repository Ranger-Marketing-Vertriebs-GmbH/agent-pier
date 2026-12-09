import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { createVaultTokenBackend } from "../../server/features/ssh/token-backend.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import {
  MCP_HEADER_KIND,
  MODEL_KEY_KIND,
  validRef,
} from "../../server/features/ssh/vault-token-wire.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const SECRET = `made-up-token-${randomUUID()}`;

const bindingFor = (origin) => ({
  kind: "plane",
  origin,
  placement: { in: "header", name: "x-api-key", prefix: "" },
});

const tokenFiles = (v) => {
  const folder = path.dirname(v.tokenFile(randomUUID()));
  return fs.existsSync(folder) ? fs.readdirSync(folder) : [];
};

test("put stores a record, answers its ref, and the access uses it", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startDestination(t);
  const { backend } = v;
  const ref = await backend.put(bindingFor(d.origin), SECRET);
  assert.ok(validRef(ref));
  assert.equal(backend.holds(ref), true);
  assert.equal(backend.fileReason, null);
  assert.ok(fs.existsSync(v.tokenFile(ref)));
  assert.equal(fs.statSync(v.tokenFile(ref)).mode & 0o777, 0o600);
  const access = backend.access(ref);
  assert.equal(access.ref, ref);
  const response = await access.fetchImpl(`${d.origin}/x`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
  assert.equal(d.requests[0].headers["x-api-key"], SECRET);
  // The held origin guards the access.
  await assert.rejects(access.fetchImpl("https://evil.example/x"), {
    code: "VAULT_FETCH_ORIGIN",
  });
  // It guards the WebSocket the access opens as well.
  assert.throws(() => access.connect("wss://evil.example/x"), {
    code: "VAULT_FETCH_ORIGIN",
  });
  assert.equal(d.requests.length, 1);
  assert.deepEqual(await backend.probe(), {
    version: 8,
    forwarder: v.forwarderSocket,
    tokens: 1,
  });
});

test("a secret outside the limits stays with the store", async (t) => {
  const v = await startTokenVault(t, vault);
  const { backend } = v;
  assert.equal(await backend.put(bindingFor("https://plane.example"), "ä"), null);
  assert.equal(await backend.put(bindingFor("https://plane.example"), " padded "), null);
  assert.equal(await backend.put(bindingFor("ftp://plane.example"), SECRET), null);
  assert.equal(
    await backend.put(
      {
        kind: "telegram-channel",
        origin: "https://api.example",
        placement: { in: "path", prefix: "bot" },
      },
      "no/slash",
    ),
    null,
  );
  assert.deepEqual(tokenFiles(v), []);
  assert.deepEqual(await backend.list(), []);
});

test("with a proxy or an own CA new tokens stay files and held tokens keep working", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startDestination(t);
  const ref = await v.backend.put(bindingFor(d.origin), SECRET);
  assert.ok(validRef(ref));
  for (const env of [{ HTTPS_PROXY: "http://p" }, { NODE_EXTRA_CA_CERTS: "/x" }]) {
    const proxied = createVaultTokenBackend({ socket: v.agentSocket, env });
    const probed = await proxied.probe();
    assert.equal(probed.forwarder, v.forwarderSocket);
    assert.equal(proxied.fileReason, "proxy-or-ca");
    assert.equal(await proxied.put(bindingFor(d.origin), `${SECRET}-new`), null);
    assert.equal(proxied.holds(ref), true);
    const response = await proxied.access(ref).fetchImpl(`${d.origin}/held`);
    assert.equal(response.status, 200);
    await response.text();
  }
  assert.deepEqual(tokenFiles(v), [`${ref}.json`]);
  assert.equal(d.requests.length, 2);
  assert.ok(d.requests.every((entry) => entry.headers["x-api-key"] === SECRET));
});

test("holds is null before the first answer and false for a ref the vault lacks", async (t) => {
  const v = await startTokenVault(t, vault);
  const { backend } = v;
  const unknown = randomUUID();
  assert.equal(backend.holds(unknown), null);
  assert.deepEqual(await backend.list(), []);
  assert.equal(backend.holds(unknown), false);
  // A probe of a served forwarder renews them as well.
  const fresh = createVaultTokenBackend({ socket: v.agentSocket, env: {} });
  assert.equal(fresh.holds(unknown), null);
  await fresh.probe();
  assert.equal(fresh.holds(unknown), false);
});

test("a stopped vault: put rejects 503, holds keeps its last answer, nothing is written", async (t) => {
  const v = await startTokenVault(t, vault);
  const { backend } = v;
  const ref = await backend.put(bindingFor("https://plane.example"), SECRET);
  await v.stop();
  await assert.rejects(backend.put(bindingFor("https://plane.example"), SECRET), {
    code: "SSH_VAULT_UNREACHABLE",
    status: 503,
  });
  await assert.rejects(backend.probe(), { code: "SSH_VAULT_UNREACHABLE", status: 503 });
  await assert.rejects(backend.list(), { code: "SSH_VAULT_UNREACHABLE", status: 503 });
  await assert.rejects(backend.remove(ref), {
    code: "SSH_VAULT_UNREACHABLE",
    status: 503,
  });
  assert.equal(backend.holds(ref), true);
  assert.equal(backend.fileReason, null);
  assert.deepEqual(tokenFiles(v), [`${ref}.json`]);
  await v.restart();
  assert.deepEqual(await backend.list(), [
    { ref, ...bindingFor("https://plane.example") },
  ]);
});

test("remove deletes the record and an unknown ref is fine", async (t) => {
  const v = await startTokenVault(t, vault);
  const { backend } = v;
  const ref = await backend.put(bindingFor("https://plane.example"), SECRET);
  await backend.remove(ref);
  assert.equal(fs.existsSync(v.tokenFile(ref)), false);
  assert.equal(backend.holds(ref), false);
  await backend.remove(ref);
  await backend.remove(randomUUID());
  assert.deepEqual(await backend.list(), []);
  await assert.rejects(backend.remove("../tokens"), TypeError);
});

test("list renews the held refs", async (t) => {
  const v = await startTokenVault(t, vault);
  const { backend } = v;
  const ref = await backend.put(bindingFor("https://plane.example"), SECRET);
  assert.equal(backend.holds(ref), true);
  fs.rmSync(v.tokenFile(ref));
  assert.equal(backend.holds(ref), true);
  assert.deepEqual(await backend.list(), []);
  assert.equal(backend.holds(ref), false);
});

test("every operation reports reachability", async (t) => {
  const v = await startTokenVault(t, vault);
  const { backend } = v;
  const observed = [];
  backend.onReachability = (reachable) => observed.push(reachable);
  const ref = await backend.put(bindingFor("https://plane.example"), SECRET);
  await backend.probe();
  await backend.list();
  await backend.remove(ref);
  assert.deepEqual(observed, [true, true, true, true]);
  // A refusal is an answer.
  await assert.rejects(
    backend.put({ ...bindingFor("https://plane.example"), kind: "Bad" }, SECRET),
    {
      code: "SSH_VAULT_REFUSED",
    },
  );
  assert.deepEqual(observed.splice(0), [true, true, true, true, true]);
  // vaultFetch reports through the backend's listener.
  const kept = await backend.put(bindingFor("https://plane.example"), SECRET);
  observed.length = 0;
  await v.stop();
  for (const operation of [
    () => backend.put(bindingFor("https://plane.example"), SECRET),
    () => backend.probe(),
    () => backend.list(),
    () => backend.remove(kept),
    () => backend.access(kept).fetchImpl("https://plane.example/x"),
  ])
    await assert.rejects(operation(), { code: "SSH_VAULT_UNREACHABLE" });
  assert.deepEqual(observed, [false, false, false, false, false]);
});

test("onChange fires when a ref comes or goes and when the reason changes", async (t) => {
  const v = await startTokenVault(t, vault);
  const { backend } = v;
  let changes = 0;
  backend.onChange = () => {
    changes += 1;
    throw new Error("a listener that throws is swallowed");
  };
  await backend.probe();
  assert.equal(changes, 1, "the held refs became known");
  await backend.probe();
  assert.equal(changes, 1);
  const ref = await backend.put(bindingFor("https://plane.example"), SECRET);
  assert.equal(changes, 2);
  await backend.list();
  assert.equal(changes, 2);
  await backend.remove(ref);
  assert.equal(changes, 3);
  await backend.remove(ref);
  assert.equal(changes, 3);
  // The token folder becomes unusable: the forwarder is gone, the reason changes.
  await v.stop();
  fs.rmSync(path.dirname(v.tokenFile(ref)), { recursive: true, force: true });
  fs.writeFileSync(path.dirname(v.tokenFile(ref)), "not a folder");
  await v.restart();
  await backend.probe();
  assert.equal(backend.fileReason, "no-forwarder");
  assert.equal(changes, 4);
  // A failed operation changes nothing.
  await v.stop();
  await assert.rejects(backend.probe(), { code: "SSH_VAULT_UNREACHABLE" });
  assert.equal(changes, 4);
});

test("a vault without a token folder reports no-forwarder", async (t) => {
  const v = await startTokenVault(t, vault);
  await v.stop();
  const folder = path.dirname(v.tokenFile(randomUUID()));
  fs.rmSync(folder, { recursive: true, force: true });
  fs.writeFileSync(folder, "not a folder");
  await v.restart();
  const { backend } = v;
  const observed = [];
  backend.onReachability = (reachable) => observed.push(reachable);
  assert.deepEqual(await backend.probe(), { version: 8, forwarder: null, tokens: 0 });
  assert.equal(backend.fileReason, "no-forwarder");
  assert.equal(await backend.put(bindingFor("https://plane.example"), SECRET), null);
  // The vault answers: list and remove have nothing to do, and it counts as reachable.
  assert.deepEqual(await backend.list(), []);
  assert.equal(await backend.remove(randomUUID()), undefined);
  assert.equal(backend.holds(randomUUID()), null);
  assert.deepEqual(observed, [true, true, true, true]);
  assert.ok(fs.statSync(folder).isFile());
});

test("no error or log line carries the secret", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startDestination(t, (_req, res) => {
    res.writeHead(302, { Location: "/elsewhere" });
    res.end();
  });
  const { backend } = v;
  const errors = [];
  const keep = (promise) => promise.catch((error) => errors.push(error));
  const ref = await backend.put(bindingFor(d.origin), SECRET);
  await keep(backend.put({ ...bindingFor(d.origin), kind: "Bad" }, SECRET));
  await keep(backend.access(ref).fetchImpl(`${d.origin}/x`));
  await keep(backend.access(randomUUID()).fetchImpl(`${d.origin}/x`));
  await keep(backend.access(ref).fetchImpl("https://evil.example/x"));
  await v.stop();
  await keep(backend.put(bindingFor(d.origin), SECRET));
  await keep(backend.access(ref).fetchImpl(`${d.origin}/x`));
  assert.equal(errors.length, 6);
  const texts = errors.map((error) =>
    [error.message, error.stack, JSON.stringify(error)].join("\n"),
  );
  // The daemon's log and audit trail, everything in its state but the record itself.
  texts.push(v.log());
  for (const entry of fs.readdirSync(v.layout.state, { recursive: true })) {
    const file = path.join(v.layout.state, entry);
    if (file === v.tokenFile(ref) || !fs.statSync(file).isFile()) continue;
    texts.push(fs.readFileSync(file, "latin1"));
  }
  for (const text of texts) assert.ok(!text.includes(SECRET));
});

test("a protocol 3 vault takes plane tokens and leaves github tokens as files", async (t) => {
  const v = await startTokenVault(t, vault);
  // The daemon speaks protocol 8; the reply is read as a protocol 3 vault's.
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 3 };
  });
  const d = await startDestination(t);
  const { backend } = v;
  const origin = d.origin;
  const placement = { in: "header", name: "authorization", prefix: "Basic " };
  const secret = Buffer.from(`x-access-token:${SECRET}`).toString("base64");
  assert.equal(backend.fileReasonFor("github"), null);
  assert.equal((await backend.probe()).version, 3);
  assert.equal(backend.fileReason, null);
  assert.equal(backend.fileReasonFor("github"), "update-needed");
  assert.equal(backend.fileReasonFor("plane"), null);
  assert.equal(await backend.put({ kind: "github", origin, placement }, secret), null);
  assert.match(
    await backend.put({ kind: "plane", origin, placement }, secret),
    /^[0-9a-f-]{36}$/,
  );
  assert.deepEqual(
    (await backend.list()).map((entry) => entry.kind),
    ["plane"],
  );
  // On a current vault the github token goes into the vault as well.
  t.mock.restoreAll();
  let changes = 0;
  backend.onChange = () => (changes += 1);
  await backend.probe();
  assert.equal(changes, 1);
  assert.ok(validRef(await backend.put({ kind: "github", origin, placement }, secret)));
  assert.equal(backend.fileReasonFor("github"), null);
});

const modelBinding = (origin) => ({
  kind: MODEL_KEY_KIND,
  origin,
  placement: { in: "header", name: "authorization", prefix: "Bearer " },
});

test("a protocol 4 vault leaves model keys files with update-needed", async (t) => {
  const v = await startTokenVault(t, vault);
  // The daemon speaks protocol 8; the reply is read as a protocol 4 vault's.
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 4 };
  });
  const d = await startDestination(t);
  const { backend } = v;
  assert.equal((await backend.probe()).version, 4);
  assert.equal(backend.fileReason, null);
  assert.equal(backend.fileReasonFor(MODEL_KEY_KIND), "update-needed");
  assert.equal(backend.fileReasonFor("github"), null);
  assert.equal(await backend.put(modelBinding(d.origin), SECRET), null);
  assert.deepEqual(await backend.list(), []);
});

test("a protocol 5 vault takes model keys", async (t) => {
  const v = await startTokenVault(t, vault);
  // The daemon speaks protocol 8; the reply is read as a protocol 5 vault's.
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 5 };
  });
  const d = await startDestination(t);
  const { backend } = v;
  assert.equal((await backend.probe()).version, 5);
  assert.equal(backend.fileReasonFor(MODEL_KEY_KIND), null);
  const ref = await backend.put(modelBinding(d.origin), SECRET);
  assert.ok(validRef(ref));
  // A key shorter than 8 characters stays with its store.
  assert.equal(await backend.put(modelBinding(d.origin), "sk-1234"), null);
  const response = await backend.access(ref).fetchImpl(`${d.origin}/v1/models`);
  assert.equal(response.status, 200);
  assert.equal(d.requests[0].headers.authorization, `Bearer ${SECRET}`);
});

test("a protocol 6 vault leaves MCP headers files; protocol 7 takes them", async (t) => {
  const v = await startTokenVault(t, vault);
  // The daemon speaks protocol 8; the reply is first read as a protocol 6 vault's.
  const versionInfo = VaultClient.prototype.versionInfo;
  let version = 6;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version };
  });
  const { backend } = v;
  assert.equal((await backend.probe()).version, 6);
  assert.equal(backend.fileReasonFor(MCP_HEADER_KIND), "update-needed");
  assert.equal(backend.fileReasonFor(MODEL_KEY_KIND), null);
  version = 7;
  assert.equal((await backend.probe()).version, 7);
  assert.equal(backend.fileReasonFor(MCP_HEADER_KIND), null);
});
