// A managed account's own catalog-provider key (OpenRouter, Z.ai) as vault records of
// kind "model-key", against the real vault daemon (unprivileged, temporary folders) and a
// loopback destination. Vendor keys (Anthropic on Claude, OpenAI on Codex) stay the
// account store's, byte for byte.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import express from "express";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { Backup } from "../../server/features/operations/backup.js";
import { Restore } from "../../server/features/operations/restore.js";
import { doorTarget } from "../../server/features/providers/model-access.js";
import { ModelKeyVault } from "../../server/features/providers/model-key-vault.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { MODEL_KEY_KIND, validRef } from "../../server/features/ssh/vault-token-wire.js";
import { accountsRoutes } from "../../server/http/routes/accounts.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const KEY = "sk-or-fixture-key-1";
const NEW_KEY = "sk-or-fixture-key-2";
const ZAI_KEY = "zai-fixture-key-1";
const OPENROUTER = { id: "openrouter", modelId: "anthropic/claude-sonnet-4.6" };
const ZAI = { id: "zai", modelId: "glm-5.3" };

async function setup(t, { tokens: given } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-mkva-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const destination = given ? null : await startDestination(t);
  const v = given ? null : await startTokenVault(t, vault);
  const backend = given ?? v.backend;
  const connections = new ProviderConnections({ dataDir });
  const accounts = new AccountStore({
    dataDir,
    home: root,
    providerConnections: connections,
  });
  const lines = [];
  const keys = new ModelKeyVault({
    connections,
    accounts,
    tokens: backend,
    originFor: () => destination?.origin ?? "https://unused.example.test",
    log: { warn: (line) => lines.push(String(line)), error: () => {} },
  });
  const profile = (id) => path.join(dataDir, "profiles", id);
  const secretPath = (id) => path.join(profile(id), "secret.json");
  const readSecret = (id) => JSON.parse(fs.readFileSync(secretPath(id), "utf8"));
  const listedRefs = async () => (await backend.list()).map((r) => r.ref).sort();
  return {
    dataDir,
    accounts,
    connections,
    backend,
    v,
    vault: keys,
    destination,
    lines,
    profile,
    secretPath,
    readSecret,
    listedRefs,
  };
}

// Every file below the profile folder with its bytes, for byte-for-byte comparisons.
function tree(directory) {
  const files = {};
  const visit = (folder, prefix) => {
    for (const name of fs.readdirSync(folder).sort()) {
      const file = path.join(folder, name);
      const relative = prefix ? `${prefix}/${name}` : name;
      if (fs.statSync(file).isDirectory()) visit(file, relative);
      else files[relative] = fs.readFileSync(file, "utf8");
    }
  };
  visit(directory, "");
  return files;
}

test("a Codex account with an OpenRouter key keeps only a marker in its profile", async (t) => {
  const { vault: keys, backend, destination, profile, readSecret } = await setup(t);
  const a = await keys.createAccount({
    name: "c",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  assert.deepEqual(Object.keys(readSecret(a.id)), ["vaultRefs"]);
  assert.deepEqual(Object.keys(readSecret(a.id).vaultRefs), ["main"]);
  assert.ok(validRef(readSecret(a.id).vaultRefs.main));
  assert.equal(a.keyStorage, "vault");
  assert.equal(a.keyFileReason, null);
  assert.equal(a.hasSecret, true);
  // Codex keeps no key of its own for a provider account.
  assert.equal(fs.existsSync(path.join(profile(a.id), "codex", "auth.json")), false);
  const [record] = await backend.list();
  assert.equal(record.kind, MODEL_KEY_KIND);
  assert.equal(record.origin, destination.origin);
  const [reach] = destination.requests;
  assert.equal(reach.url, "/api/v1/models");
  assert.equal(reach.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(await keys.target(`a-${a.id}`, "main"), {
    ref: readSecret(a.id).vaultRefs.main,
    origin: "https://openrouter.ai",
    basePaths: ["/api", "/api/v1"],
  });
  assert.equal(JSON.stringify(a).includes(KEY), false);
});

test("a Claude account with an Anthropic key is untouched and has no storage line", async (t) => {
  const { vault: keys, backend, destination, readSecret } = await setup(t);
  const a = await keys.createAccount({
    name: "k",
    tool: "claude",
    apiKey: "sk-ant-fake-0001",
  });
  assert.deepEqual(readSecret(a.id), { apiKey: "sk-ant-fake-0001" });
  assert.equal(a.keyStorage, null);
  assert.equal(a.keyFileReason, null);
  assert.deepEqual(await backend.list(), []);
  assert.equal(destination.requests.length, 0);
});

test("vendor-key accounts are left untouched by the move and by saves in vault mode", async (t) => {
  const { vault: keys, accounts, backend, destination, profile } = await setup(t);
  const claude = accounts.create({
    name: "k",
    tool: "claude",
    apiKey: "sk-ant-fake-0001",
  });
  const codex = accounts.create({ name: "o", tool: "codex", apiKey: "sk-openai-fake-1" });
  const before = { claude: tree(profile(claude.id)), codex: tree(profile(codex.id)) };
  assert.deepEqual(await keys.moveAll(), { moved: 0, left: 0 });
  assert.deepEqual(keys.tokenStore().plaintext(), []);
  assert.deepEqual(keys.tokenStore().markers(), []);
  assert.deepEqual(tree(profile(claude.id)), before.claude);
  assert.deepEqual(tree(profile(codex.id)), before.codex);
  // A rotation in vault mode writes what the store alone writes.
  await keys.updateAccount(codex.id, { name: "o", apiKey: "sk-openai-fake-2" });
  const twin = accounts.create({ name: "t", tool: "codex", apiKey: "sk-openai-fake-1" });
  accounts.update(twin.id, { name: "t", apiKey: "sk-openai-fake-2" });
  assert.deepEqual(tree(profile(codex.id)), tree(profile(twin.id)));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(profile(codex.id), "codex/auth.json"), "utf8"))
      .OPENAI_API_KEY,
    "sk-openai-fake-2",
  );
  assert.equal(accounts.environment(codex.id).OPENAI_API_KEY, "sk-openai-fake-2");
  // A vendor key file the vault cannot read is never read: saves, the move, the
  // adapter and removal all go on.
  fs.writeFileSync(path.join(profile(claude.id), "secret.json"), "{");
  const renamed = await keys.updateAccount(claude.id, { name: "renamed" });
  assert.equal(renamed.keyStorage, null);
  assert.deepEqual(await keys.moveAll(), { moved: 0, left: 0 });
  assert.deepEqual(keys.tokenStore().markers(), []);
  assert.equal(keys.view(accounts.get(claude.id), "account").keyStorage, null);
  await keys.removeAccount(claude.id);
  assert.equal(fs.existsSync(profile(claude.id)), false);
  assert.deepEqual(await backend.list(), []);
  assert.equal(destination.requests.length, 0);
});

test("moveAll moves catalog-provider account keys and skips vendor keys", async (t) => {
  const { vault: keys, accounts, connections, readSecret, lines } = await setup(t);
  const router = accounts.create({
    name: "r",
    tool: "opencode",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  const vendor = accounts.create({
    name: "k",
    tool: "claude",
    apiKey: "sk-ant-fake-0001",
  });
  const connection = connections.create({
    providerId: "openrouter",
    name: "OR",
    apiKey: NEW_KEY,
  });
  const keyless = accounts.create({ name: "n", tool: "opencode", provider: OPENROUTER });
  assert.deepEqual(await keys.moveAll(), { moved: 2, left: 0 });
  assert.deepEqual(Object.keys(readSecret(router.id)), ["vaultRefs"]);
  assert.deepEqual(readSecret(vendor.id), { apiKey: "sk-ant-fake-0001" });
  assert.deepEqual(Object.keys(connections.secret(connection.id)), ["vaultRefs"]);
  assert.equal(accounts.secret(accounts.get(keyless.id)), null);
  assert.equal(accounts.get(router.id).hasSecret, true);
  assert.equal(keys.view(accounts.get(router.id), "account").keyStorage, "vault");
  assert.deepEqual(lines, []);
  assert.deepEqual(await keys.moveAll(), { moved: 0, left: 0 });
});

test("the vault notice counts no vendor-key account", async (t) => {
  const { vault: keys, accounts } = await setup(t);
  const router = accounts.create({
    name: "r",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  accounts.create({ name: "k", tool: "claude", apiKey: "sk-ant-fake-0001" });
  accounts.create({ name: "o", tool: "codex", apiKey: "sk-openai-fake-1" });
  accounts.create({ name: "p", tool: "opencode", apiKey: "sk-openai-fake-2" });
  assert.deepEqual(keys.tokenStore().plaintext(), [
    {
      id: `a-${router.id}`,
      origin: "https://openrouter.ai",
      placement: { in: "header", name: "authorization", prefix: "Bearer " },
      secret: KEY,
    },
  ]);
});

test("the adapter names account markers and takes their key back in", async (t) => {
  const { vault: keys, readSecret, destination } = await setup(t);
  const a = await keys.createAccount({
    name: "c",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  const { main } = readSecret(a.id).vaultRefs;
  const adapter = keys.tokenStore();
  assert.deepEqual(adapter.markers(), [main]);
  assert.deepEqual(adapter.markerGroups(), [[main]]);
  assert.deepEqual(adapter.plaintext(), []);
  assert.equal(adapter.takeIn(main, KEY, { origin: destination.origin }), true);
  assert.deepEqual(readSecret(a.id), { apiKey: KEY });
});

test("a snapshot with credentials carries the account marker and restore puts it back", async (t) => {
  const temporary = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-account-key-backup-")),
  );
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const dataDir = path.join(temporary, "data"),
    target = path.join(temporary, "restored");
  const ref = "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab";
  const accounts = new AccountStore({ dataDir, home: temporary });
  const account = accounts.create(
    { name: "Vaulted", tool: "opencode", apiKey: KEY, provider: OPENROUTER },
    { vaultRefs: { main: ref } },
  );
  assert.deepEqual(accounts.secret(account), { vaultRefs: { main: ref } });
  const passphrase = "account key backup fixture phrase";
  const backup = await new Backup({ dataDir }).create({
    withCredentials: true,
    passphrase,
  });
  await new Restore({ dataDir }).apply({
    archive: backup.file,
    targetDataDir: target,
    passphrase,
  });
  const restoredFile = path.join(target, "profiles", account.id, "secret.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(restoredFile, "utf8")), {
    vaultRefs: { main: ref },
  });
  const restored = new AccountStore({ dataDir: target, home: temporary });
  assert.equal(restored.get(account.id).hasSecret, true);
});

test("environment() of a moved account carries no key and no token", async (t) => {
  const { vault: keys, accounts } = await setup(t);
  const { id } = await keys.createAccount({
    name: "r",
    tool: "opencode",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  const env = accounts.environment(id);
  assert.equal(env.OPENROUTER_API_KEY ?? "", "");
  assert.equal(
    Object.values(env).some((value) => String(value).includes(KEY)),
    false,
  );
});

test("a provider switch needs the key again; rotation, switch and removal drop old records", async (t) => {
  const { vault: keys, readSecret, listedRefs } = await setup(t);
  const a = await keys.createAccount({
    name: "r",
    tool: "opencode",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  const first = readSecret(a.id).vaultRefs.main;
  await assert.rejects(keys.updateAccount(a.id, { name: "r", provider: ZAI }), {
    status: 409,
  });
  assert.deepEqual(readSecret(a.id), { vaultRefs: { main: first } });
  // A rename and a model change keep the marker.
  await keys.updateAccount(a.id, { name: "renamed" });
  assert.deepEqual(readSecret(a.id), { vaultRefs: { main: first } });
  // A rotation replaces the record.
  await keys.updateAccount(a.id, { name: "r", apiKey: NEW_KEY });
  const second = readSecret(a.id).vaultRefs.main;
  assert.notEqual(second, first);
  assert.deepEqual(await listedRefs(), [second]);
  // A switch with its key gets records of its own.
  const zai = await keys.updateAccount(a.id, {
    name: "z",
    provider: ZAI,
    apiKey: ZAI_KEY,
  });
  const third = readSecret(a.id).vaultRefs.main;
  assert.equal(zai.keyStorage, "vault");
  assert.deepEqual(await listedRefs(), [third]);
  // A switch to the vendor key leaves the vault: a plaintext key, no record.
  const vendor = await keys.updateAccount(a.id, {
    name: "v",
    provider: null,
    apiKey: "sk-openai-fake-1",
  });
  assert.deepEqual(readSecret(a.id), { apiKey: "sk-openai-fake-1" });
  assert.equal(vendor.keyStorage, null);
  assert.deepEqual(await listedRefs(), []);
  // Back to a catalog provider, then the key removed.
  await keys.updateAccount(a.id, { name: "r", provider: OPENROUTER, apiKey: KEY });
  assert.equal((await listedRefs()).length, 1);
  const removed = await keys.updateAccount(a.id, { name: "r", removeApiKey: true });
  assert.equal(removed.hasSecret, false);
  assert.equal(removed.keyStorage, null);
  assert.deepEqual(await listedRefs(), []);
});

test("removing an account removes its records", async (t) => {
  const { vault: keys, accounts, listedRefs } = await setup(t);
  const a = await keys.createAccount({
    name: "r",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  assert.equal((await listedRefs()).length, 1);
  await keys.removeAccount(a.id);
  assert.deepEqual(await listedRefs(), []);
  assert.throws(() => accounts.get(a.id), { status: 404 });
});

test("a ref the vault does not hold shows missing; the view hook applies to list and get", async (t) => {
  const { vault: keys, accounts, backend } = await setup(t);
  accounts.view = (record) => keys.view(record, "account");
  const a = await keys.createAccount({
    name: "r",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  assert.equal(keys.view(accounts.get(a.id), "account").keyStorage, "vault");
  assert.equal(accounts.list().find((entry) => entry.id === a.id).keyStorage, "vault");
  assert.equal(accounts.get("local-claude").keyStorage, null);
  await backend.remove(keys.refs(`a-${a.id}`).main);
  assert.equal(accounts.get(a.id).keyStorage, "missing");
  assert.equal(await keys.target(`a-${a.id}`, "main"), "missing");
});

test("the door refuses a marker naming a connection's record (AGENTPIER-537)", async (t) => {
  const { vault: keys, secretPath, readSecret } = await setup(t);
  const target = doorTarget(keys);
  const connection = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  const own = await keys.createAccount({
    name: "own",
    tool: "codex",
    apiKey: NEW_KEY,
    provider: OPENROUTER,
  });
  const other = await keys.createAccount({
    name: "other",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  const connectionRef = keys.refs(`c-${connection.id}`).main;
  const ownRef = readSecret(own.id).vaultRefs.main;
  // Each credential reaches its own record.
  assert.equal((await target(`c-${connection.id}`, "main")).ref, connectionRef);
  assert.equal((await target(`a-${own.id}`, "main")).ref, ownRef);
  // An account's sessions write its folder: a marker naming the connection's record of
  // the same origin gives the account nothing, and the connection keeps its record.
  fs.writeFileSync(
    secretPath(other.id),
    JSON.stringify({ vaultRefs: { main: connectionRef } }),
  );
  assert.equal(await target(`a-${other.id}`, "main"), "missing");
  assert.equal((await target(`c-${connection.id}`, "main")).ref, connectionRef);
  // Two accounts naming one record: no connection names it, so neither account knocks
  // the other out (using another account's record stays a documented limit).
  fs.writeFileSync(secretPath(other.id), JSON.stringify({ vaultRefs: { main: ownRef } }));
  assert.equal((await target(`a-${own.id}`, "main")).ref, ownRef);
  assert.equal((await target(`a-${other.id}`, "main")).ref, ownRef);
  // Unknown names and keys that are files answer as before.
  assert.equal(await target("a-unknown", "main"), null);
});

test("an account marker outside vault mode shows missing", async (t) => {
  const { vault: keys, accounts, connections } = await setup(t);
  const a = await keys.createAccount({
    name: "r",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  const files = new ModelKeyVault({
    connections,
    accounts,
    tokens: createFileTokenBackend(),
  });
  accounts.view = (record) => files.view(record, "account");
  assert.equal(accounts.get(a.id).keyStorage, "missing");
  assert.equal(accounts.get("local-claude").keyStorage, null);
});

test("an account key stays a file with a 7-character key", async (t) => {
  const { vault: keys, backend, readSecret } = await setup(t);
  const a = await keys.createAccount({
    name: "r",
    tool: "codex",
    apiKey: "1234567",
    provider: OPENROUTER,
  });
  assert.deepEqual(readSecret(a.id), { apiKey: "1234567", fileReason: "outside-limits" });
  assert.equal(a.keyStorage, "file");
  assert.equal(a.keyFileReason, "outside-limits");
  assert.deepEqual(await backend.list(), []);
});

test("file mode saves accounts exactly as before", async (t) => {
  const {
    vault: keys,
    accounts,
    readSecret,
  } = await setup(t, { tokens: createFileTokenBackend() });
  const a = await keys.createAccount({
    name: "r",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  assert.deepEqual(readSecret(a.id), { apiKey: KEY });
  assert.equal(a.keyStorage, null);
  const { keyStorage: _s, keyFileReason: _r, ...plain } = a;
  assert.deepEqual(plain, accounts.get(a.id));
  await keys.updateAccount(a.id, { name: "r", apiKey: NEW_KEY });
  assert.deepEqual(readSecret(a.id), { apiKey: NEW_KEY });
  assert.equal(accounts.environment(a.id).OPENAI_API_KEY, undefined);
  assert.deepEqual(await keys.moveAll(), { moved: 0, left: 0 });
  assert.equal(await keys.target(`a-${a.id}`, "main"), null);
  await keys.removeAccount(a.id);
  assert.throws(() => accounts.get(a.id), { status: 404 });
});

test("the account routes save through the model key vault when one is set", async (t) => {
  const { accounts } = await setup(t, { tokens: createFileTokenBackend() });
  const calls = [];
  const services = {
    accounts,
    plugins: { isBusy: () => false },
    activeFor: async () => false,
    mutateAccount: (_id, operation) => operation(),
  };
  const app = express();
  app.use(express.json(), accountsRoutes(services));
  app.use((error, _request, response, _next) =>
    response.status(error.status || 500).json({ error: error.message }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (route, method, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  // Without a model key vault, the store saves as before.
  const plain = await (
    await request("/accounts", "POST", { name: "Plain", tool: "claude" })
  ).json();
  assert.equal(plain.keyStorage, undefined);
  // Set later (resolved per request).
  services.modelKeys = {
    async createAccount(body) {
      calls.push(["create", body.name]);
      return { ...accounts.create(body), keyStorage: "vault" };
    },
    async updateAccount(id, body) {
      calls.push(["update", id, body]);
      return { ...accounts.update(id, body), keyStorage: "vault" };
    },
    async removeAccount(id) {
      calls.push(["remove", id]);
      accounts.remove(id);
    },
  };
  const created = await request("/accounts", "POST", {
    name: "R",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  assert.equal(created.status, 201);
  const saved = await created.json();
  assert.equal(saved.keyStorage, "vault");
  const patched = await request(`/accounts/${saved.id}`, "PATCH", { name: "Renamed" });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).name, "Renamed");
  assert.equal((await request(`/accounts/${saved.id}`, "DELETE")).status, 204);
  assert.deepEqual(calls, [
    ["create", "R"],
    ["update", saved.id, { name: "Renamed" }],
    ["remove", saved.id],
  ]);
});

test("an account's key file is never read through a link", async (t) => {
  const { vault: keys, accounts, secretPath, dataDir } = await setup(t);
  const a = await keys.createAccount({
    name: "r",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  // A session of the account may write its folder: it links the key file elsewhere.
  const elsewhere = path.join(dataDir, "elsewhere.json");
  fs.copyFileSync(secretPath(a.id), elsewhere);
  fs.rmSync(secretPath(a.id));
  fs.symlinkSync(elsewhere, secretPath(a.id));
  const account = accounts.accounts.find((entry) => entry.id === a.id);
  assert.throws(() => accounts.secret(account), { code: "ELOOP" });
  assert.throws(() => keys.refs(`a-${a.id}`), { code: "ELOOP" });
  assert.throws(() => keys.tokenStore().markers(), { code: "ELOOP" });
  assert.equal(keys.view(accounts.get(a.id), "account").keyStorage, null);
  // A second name for the file (a hard link) is refused as well.
  fs.rmSync(secretPath(a.id));
  fs.linkSync(elsewhere, secretPath(a.id));
  assert.throws(() => accounts.secret(account), { status: 400 });
});

// The store's next write of accounts.json fails (its folder lies below a regular file),
// after the key file was written; the store's own save and its undo run as in production.
function failSaveOnce(store) {
  const real = store.file;
  const blocker = path.join(path.dirname(real), "save-blocker");
  fs.writeFileSync(blocker, "");
  let failed = false;
  Object.defineProperty(store, "file", {
    configurable: true,
    get() {
      if (failed) return real;
      failed = true;
      return path.join(blocker, "folder", "accounts.json");
    },
  });
}

test("an account save that fails leaves no profile, record or orphaned marker", async (t) => {
  const { vault: keys, accounts, profile, listedRefs, readSecret } = await setup(t);
  const before = accounts.list().length;
  failSaveOnce(accounts);
  await assert.rejects(
    keys.createAccount({ name: "r", tool: "codex", apiKey: KEY, provider: OPENROUTER }),
    { code: "ENOTDIR" },
  );
  assert.equal(accounts.list().length, before);
  assert.deepEqual(await listedRefs(), []);
  assert.deepEqual(fs.readdirSync(path.dirname(profile("x"))), []);
  // A provider switch whose save fails keeps the old marker and its records.
  const a = await keys.createAccount({
    name: "r",
    tool: "opencode",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  const old = readSecret(a.id);
  failSaveOnce(accounts);
  await assert.rejects(
    keys.updateAccount(a.id, { name: "r", apiKey: ZAI_KEY, provider: ZAI }),
    { code: "ENOTDIR" },
  );
  assert.deepEqual(readSecret(a.id), old);
  assert.deepEqual(await listedRefs(), Object.values(old.vaultRefs).sort());
  // The account in memory is the saved one, so the next save of any account keeps it.
  assert.equal(accounts.get(a.id).provider.id, OPENROUTER.id);
  assert.equal(keys.view(accounts.get(a.id), "account").keyStorage, "vault");
  await keys.createAccount({ name: "other", tool: "codex", apiKey: NEW_KEY });
  const onDisk = JSON.parse(fs.readFileSync(accounts.file, "utf8"));
  assert.equal(onDisk.find((entry) => entry.id === a.id).provider.id, OPENROUTER.id);
});

test("a new account that fails after it was saved keeps its records", async (t) => {
  const { vault: keys, accounts, listedRefs, readSecret } = await setup(t);
  accounts.logins = {
    settle: async () => {},
    environment: () => {
      throw new Error("The login store failed");
    },
  };
  await assert.rejects(
    keys.createAccount({ name: "r", tool: "codex", apiKey: KEY, provider: OPENROUTER }),
    /login store/,
  );
  accounts.logins = null;
  const [saved] = accounts.list().filter((entry) => entry.kind === "managed");
  assert.deepEqual(await listedRefs(), Object.values(readSecret(saved.id).vaultRefs));
});

test("a down vault fails an account save and changes nothing", async (t) => {
  const { vault: keys, accounts, v, dataDir, readSecret } = await setup(t);
  const a = await keys.createAccount({
    name: "r",
    tool: "opencode",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  const marker = readSecret(a.id);
  const before = accounts.list();
  const profiles = fs.readdirSync(path.join(dataDir, "profiles")).sort();
  await v.stop();
  const down = { code: "SSH_VAULT_UNREACHABLE" };
  await assert.rejects(
    keys.createAccount({ name: "n", tool: "codex", apiKey: KEY, provider: OPENROUTER }),
    down,
  );
  await assert.rejects(keys.updateAccount(a.id, { name: "r", apiKey: NEW_KEY }), down);
  await assert.rejects(
    keys.updateAccount(a.id, { name: "r", apiKey: ZAI_KEY, provider: ZAI }),
    down,
  );
  // No new account or profile, the old marker and settings as they were.
  assert.deepEqual(accounts.list(), before);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "profiles")).sort(), profiles);
  assert.deepEqual(readSecret(a.id), marker);
  // A vendor key does not need the vault.
  const vendor = await keys.createAccount({ name: "o", tool: "codex", apiKey: NEW_KEY });
  assert.equal(vendor.keyStorage, null);
});
