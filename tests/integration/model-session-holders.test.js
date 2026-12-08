// The model door's holders of sessions and Craft builder children: a launch, a reload
// and a Craft child of an account whose provider key the vault holds get the door URL
// and their own access token, never the key; deletion and the child's exit revoke it.
// Against the real vault daemon (unprivileged, temporary folders), the real GitHub
// broker of the start's token step, a loopback destination and the real stores; the
// session manager and the launch adapters are stubs.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { createSessionLifecycle } from "../../server/application/session-lifecycle.js";
import { createReloadLifecycle } from "../../server/application/session-reload-lifecycle.js";
import { deleteSession } from "../../server/application/session-deletion.js";
import { wireVaultTokens } from "../../server/application/vault-token-wiring.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { RebuildChildren } from "../../server/features/craft/rebuild-children.js";
import {
  craftHolder,
  sessionHolder,
} from "../../server/features/providers/model-access.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";
import { collector, dataFolder } from "../helpers/token-store-seed.js";
import { send } from "../helpers/stub-model-forwarder.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const KEY = `sk-or-fixture-${randomUUID()}`;
const OPENROUTER = { id: "openrouter", modelId: "anthropic/claude-sonnet-4.6" };
const unavailable = {
  status: 503,
  message: serverMessages.providers.modelAccessUnavailable,
};

// Every file below `directory` with its text, joined.
const filesUnder = (directory) =>
  fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");

/**
 * A start in vault mode with the GitHub broker, a Codex account whose OpenRouter key
 * the vault holds (a marker), the sessions `sessionIds` names at the start, and the
 * session lifecycle on stub adapters. `created` records the session manager's creates.
 */
async function start(t, { sessionIds = [], seedHolders = null } = {}) {
  const dataDir = dataFolder(t, "ap-msh-");
  const destination = await startDestination(t);
  const v = await startTokenVault(t, vault);
  const cli = path.join(dataDir, "codex");
  fs.writeFileSync(cli, "#!/bin/sh\n", { mode: 0o755 });
  const connections = new ProviderConnections({ dataDir });
  const accounts = new AccountStore({
    dataDir,
    home: dataDir,
    providerConnections: connections,
    versions: { read: async () => "2.2.0" },
  });
  const repositories = new RepositoryStore({ dataDir, home: dataDir });
  t.after(() => repositories.close());
  const ghDirectory = path.join(dataDir, "github-sessions");
  fs.mkdirSync(ghDirectory, { recursive: true });
  const stored = sessionIds.map((id) => ({ id }));
  const created = [];
  const passThrough = () => ({
    prepare: async ({ launch }) => launch,
    discard: async () => {},
  });
  const services = {
    config: { dataDir, home: dataDir },
    live: { invalidate() {} },
    sshVault: { tokenBackend: v.backend },
    sshManagement: { store: { keyBackend: { agentSocket: v.agentSocket } } },
    providerConnections: connections,
    accounts,
    repositories,
    github: { directory: ghDirectory, sync: async () => {}, ...passThrough() },
    sessions: {
      list: async () => stored,
      create: async (record) => {
        const session = { ...record, status: "running" };
        created.push(session);
        stored.push(session);
        return session;
      },
      stop: async () => {},
      remove: async (id) => {
        const index = stored.findIndex((session) => session.id === id);
        if (index >= 0) stored.splice(index, 1);
      },
    },
    ticketStore: {
      tokenStore: () => ({
        kind: "plane",
        markers: () => [],
        plaintext: () => [],
        commit: () => false,
        settle: () => {},
        takeIn: () => false,
      }),
    },
    providerAccess: {
      resolve: (body) => ({ account: accounts.get(body.accountId) }),
    },
    preferences: { get: () => ({ defaultCwd: dataDir }) },
    tools: () => [{ id: "codex", installed: true, path: cli }],
    directory: async (folder) => folder,
    history: { readReloadContext: async () => ({}) },
    agentbus: passThrough(),
    memoryIntegration: passThrough(),
    bindings: passThrough(),
    requests: passThrough(),
    nonoSandbox: passThrough(),
  };
  const brokerHome = fs.mkdtempSync("/tmp/apmsh-");
  t.after(() => fs.rmSync(brokerHome, { recursive: true, force: true }));
  t.after(() => services.githubBroker?.close());
  if (seedHolders) {
    const accessFile = path.join(dataDir, "github-broker", "access.json");
    fs.mkdirSync(path.dirname(accessFile), { recursive: true });
    fs.writeFileSync(accessFile, JSON.stringify({ version: 1, holders: seedHolders }), {
      mode: 0o600,
    });
  }
  await wireVaultTokens(services, {
    log: collector(),
    originFor: () => destination.origin,
    brokerSeams: {
      home: brokerHome,
      directRequest: () => {
        throw new Error("the GitHub broker sends no request in this test");
      },
    },
  });
  const account = await services.modelKeys.createAccount({
    name: "OR",
    tool: "codex",
    apiKey: KEY,
    provider: OPENROUTER,
  });
  const secretFile = path.join(dataDir, "profiles", account.id, "secret.json");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(secretFile, "utf8"))), [
    "vaultRefs",
  ]);
  const lifecycle = createSessionLifecycle(services);
  const broker = services.githubBroker;
  return {
    dataDir,
    v,
    services,
    accounts,
    account,
    broker,
    created,
    stored,
    lifecycle,
    token: (holder) => broker.token(holder),
    launch: (body = {}, trusted = {}) =>
      lifecycle.launch({ accountId: account.id, ...body }, false, trusted),
  };
}

// The launch carries `token` and never the key, in its values and the profile's files.
function assertDoorOnly(s, launch, token) {
  assert.equal(typeof token, "string");
  assert.ok(Object.values(launch.env).includes(token));
  const text = JSON.stringify(launch);
  assert.equal(text.includes(KEY), false);
  assert.equal(filesUnder(path.join(s.dataDir, "profiles")).includes(KEY), false);
  assert.ok(launch.openPorts.includes(s.broker.port));
  assert.equal(launch.env.NO_PROXY.split(",").includes("127.0.0.1"), true);
}

test("a session launch carries a model:session token for its own id", async (t) => {
  const s = await start(t);
  const session = await s.launch({}, { id: "s1" });
  const token = s.token(sessionHolder("s1"));
  assertDoorOnly(s, session, token);
  assert.deepEqual(s.services.modelAccess.nameFor(s.account), `a-${s.account.id}`);
  // A launch without a trusted id gets the token of the id it generates.
  const other = await s.launch();
  assert.notEqual(other.id, "s1");
  const second = s.token(sessionHolder(other.id));
  assert.notEqual(second, token);
  assertDoorOnly(s, other, second);
});

test("a reload reuses the session's token", async (t) => {
  const s = await start(t);
  const session = await s.launch({}, { id: "s1" });
  const token = s.token(sessionHolder("s1"));
  const reload = createReloadLifecycle(s.services);
  const plan = await reload.prepareReload(
    { ...session, provider: session.provider, cwd: s.dataDir },
    "native-1",
  );
  assert.equal(s.token(sessionHolder("s1")), token);
  assertDoorOnly(s, plan.launch, token);
});

test("a session the start retain dropped gets a fresh token at its reload", async (t) => {
  const old = randomUUID();
  const s = await start(t, {
    seedHolders: { [sessionHolder("gone")]: { token: old, grants: { models: [] } } },
  });
  assert.equal(s.token(sessionHolder("gone")), null);
  const reload = createReloadLifecycle(s.services);
  const plan = await reload.prepareReload(
    {
      id: "gone",
      status: "stopped",
      tool: "codex",
      accountId: s.account.id,
      cwd: s.dataDir,
      launchMode: "default",
      provider: { id: "openrouter", requestedModelId: OPENROUTER.modelId },
    },
    "native-1",
  );
  const token = s.token(sessionHolder("gone"));
  assert.notEqual(token, old);
  assertDoorOnly(s, plan.launch, token);
});

test("deleting a session revokes its model holder", async (t) => {
  const s = await start(t);
  const session = await s.launch({}, { id: "s1" });
  assert.ok(s.token(sessionHolder("s1")));
  const discard = { discard: async () => {} };
  await deleteSession(
    {
      ...s.services,
      chatDelivery: discard,
      chatAttachments: discard,
      activity: { remove() {} },
      chat: { remove() {} },
      models: { remove() {} },
    },
    session,
  );
  assert.equal(s.token(sessionHolder("s1")), null);
});

test("a launch that fails after the token was issued revokes it", async (t) => {
  const s = await start(t);
  s.services.nonoSandbox = {
    prepare: async () => {
      throw new Error("sandbox refused");
    },
  };
  const lifecycle = createSessionLifecycle(s.services);
  await assert.rejects(
    lifecycle.launch({ accountId: s.account.id }, false, { id: "s1" }),
    /sandbox refused/,
  );
  assert.equal(s.token(sessionHolder("s1")), null);
});

// The Craft builder children of `s` on a client stub; `spawned` records each start.
function craftChildren(s) {
  const spawned = [];
  const children = new RebuildChildren({
    dataDir: s.dataDir,
    craft: {
      root: s.dataDir,
      component: () => ({ directory: "/c", home: "/c/home" }),
      writeConfig() {},
    },
    accounts: s.accounts,
    clientFactory: async ({ env }) => {
      const listeners = new Set();
      const client = {
        alive: true,
        onExit: (listener) => listeners.add(listener),
        close: async () => {
          client.alive = false;
          for (const listener of listeners) listener({ expected: true });
        },
        exit: () => {
          client.alive = false;
          for (const listener of listeners) listener({ expected: false });
        },
      };
      spawned.push({ env, client });
      return client;
    },
    timers: { setTimeout: () => 0, clearTimeout() {} },
    idleMs: 1000,
    running: () => false,
    lost: () => {},
  });
  return { children, spawned };
}

test("a Craft child gets a model:craft token and loses it at exit", async (t) => {
  const s = await start(t);
  const { children, spawned } = craftChildren(s);
  const key = children.key(s.account.id, "deep");
  await children.use(s.account.id, "deep", async () => {});
  const token = s.token(craftHolder(key));
  assert.equal(typeof token, "string");
  const { env } = spawned[0];
  assert.ok(Object.values(env).includes(token));
  assert.equal(JSON.stringify(env).includes(KEY), false);
  assert.equal(env.NO_PROXY.split(",").includes("127.0.0.1"), true);
  spawned[0].client.exit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.token(craftHolder(key)), null);

  // A second child gets a token again; the close revokes it.
  await children.use(s.account.id, "deep", async () => {});
  assert.ok(s.token(craftHolder(key)));
  await children.close(() => []);
  assert.equal(s.token(craftHolder(key)), null);
});

test("a launch with a moved key never reads a key file, vault down or broker down", async (t) => {
  const s = await start(t);
  // Vault down: the launch succeeds with the door; a model request answers 502.
  await s.v.stop();
  const session = await s.launch({}, { id: "s1" });
  const token = s.token(sessionHolder("s1"));
  assertDoorOnly(s, session, token);
  const answer = await send(s.broker.port, {
    path: `/model/a-${s.account.id}/main/api/v1/chat/completions`,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(answer.status, 502);
  assert.equal(JSON.parse(answer.body).error.message, "The key vault is not reachable.");

  // Broker not listening: the launch fails with the 503 and creates nothing.
  await s.broker.close();
  const count = s.created.length;
  await assert.rejects(s.launch({}, { id: "s2" }), unavailable);
  // Broker never started (no model access at all): the same 503.
  s.services.providerConnections.modelAccess = null;
  delete s.services.modelAccess;
  await assert.rejects(s.launch({}, { id: "s3" }), unavailable);
  assert.equal(s.created.length, count);
  for (const id of ["s2", "s3"]) assert.equal(s.token(sessionHolder(id)), null);
  // A Craft builder child of the account is refused the same way, before it starts.
  const craft = craftChildren(s);
  await assert.rejects(
    craft.children.use(s.account.id, "deep", async () => {}),
    unavailable,
  );
  assert.equal(craft.spawned.length, 0);
  assert.equal(s.token(craftHolder(craft.children.key(s.account.id, "deep"))), null);
  assert.equal(filesUnder(path.join(s.dataDir, "profiles")).includes(KEY), false);
});

test("a launch onto an account without a door drops the session's earlier grant", async (t) => {
  const s = await start(t);
  await s.launch({}, { id: "s1" });
  assert.ok(s.token(sessionHolder("s1")));
  // A reload of the session onto a Codex account with its own OpenAI key.
  const vendor = s.accounts.create({
    name: "OpenAI",
    tool: "codex",
    apiKey: `sk-openai-fixture-${randomUUID()}`,
  });
  const cli = s.services.tools()[0].path;
  await s.accounts.command(vendor.id, { codex: cli }, false, "default", {
    modelHolder: sessionHolder("s1"),
  });
  assert.equal(s.token(sessionHolder("s1")), null);
});

test("a marker in file mode fails the launch and says to enter the key again", async (t) => {
  const s = await start(t);
  // As a vault-mode backup restored into file mode: the marker stays, no model access
  // exists, and a restart would not help.
  s.services.providerConnections.modelAccess = null;
  delete s.services.modelAccess;
  s.services.modelKeys.tokens = createFileTokenBackend();
  const gone = {
    status: 409,
    message: serverMessages.providers.providerKeyNoLongerAvailable,
  };
  await assert.rejects(s.launch(), gone);
  assert.equal(s.created.length, 0);
  const craft = craftChildren(s);
  await assert.rejects(
    craft.children.use(s.account.id, "deep", async () => {}),
    gone,
  );
  assert.equal(craft.spawned.length, 0);
  // The account shows that its key must be entered again, and holds none.
  assert.equal(s.accounts.get(s.account.id).keyStorage, "missing");
  assert.equal(s.accounts.get(s.account.id).hasSecret, false);
});

test("other environment() callers get no key and no token", async (t) => {
  const s = await start(t);
  await s.launch({}, { id: "s1" });
  const token = s.token(sessionHolder("s1"));
  for (const env of [
    s.accounts.environment(s.account.id),
    s.accounts.environment(s.account.id, { ownSshAgent: false }),
  ]) {
    assert.equal(env.OPENROUTER_API_KEY ?? "", "");
    assert.equal(Object.values(env).includes(token), false);
    assert.equal(JSON.stringify(env).includes(KEY), false);
  }
});

test("a sandboxed launch gets the broker port in openPorts", async (t) => {
  const s = await start(t);
  let seen;
  s.services.nonoSandbox = {
    prepare: async ({ launch, profile }) => {
      seen = { openPorts: launch.openPorts, profile };
      return launch;
    },
  };
  const lifecycle = createSessionLifecycle(s.services);
  await lifecycle.launch({ accountId: s.account.id, nonoProfile: "default" }, false, {
    id: "s1",
  });
  assert.equal(seen.profile, "default");
  assert.ok(seen.openPorts.includes(s.broker.port));
});
