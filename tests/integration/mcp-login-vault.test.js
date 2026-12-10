// McpLoginVault (server/features/mcp-servers/mcp-login-vault.js): an MCP server's OAuth
// login moves into the key vault right after it completes (the file keeps a marker),
// stays a file with a reason when it cannot, loses its vault record at a logout, a
// removal or a changed URL, and reads its status from the vault's list. Against the
// real vault daemon (unprivileged, temporary folders) and a local OAuth MCP server.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  AgentPierMcpOAuth,
  McpOAuthVault,
} from "../../server/features/mcp-servers/mcp-oauth-agentpier.js";
import { McpOAuthHolders } from "../../server/features/mcp-servers/mcp-oauth-holders.js";
import { McpLoginVault } from "../../server/features/mcp-servers/mcp-login-vault.js";
import {
  loginBinding,
  loginRef,
  loginTokens,
  staleLoginRef,
} from "../../server/features/mcp-servers/mcp-login-rules.js";
import { codedError } from "../../server/features/ssh/ssh-agent-shared.js";
import {
  createFileTokenBackend,
  createVaultTokenBackend,
} from "../../server/features/ssh/token-backend.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { OAUTH_PLACEMENT } from "../../server/features/ssh/vault-token-wire.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import {
  keepAccessProtocol,
  startTokenVault,
} from "../helpers/vault-token-backend-fixture.js";
import { dataFolder } from "../helpers/token-store-seed.js";
import { approve, oauthMcpServer } from "../helpers/mcp-oauth-test-server.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const redirectUrl = "http://127.0.0.1:4380/api/mcp-servers/oauth/callback";
const silent = { warn() {}, info() {}, error() {} };
const renewedAccess = "plain-words-renewed-access";

/** The OAuth MCP server, the daemon, the login file and McpLoginVault over them. */
async function setup(t, { tokens: wrap, expiresIn, log = silent } = {}) {
  const dataDir = dataFolder(t, "ap-mlv-");
  const oauth = await oauthMcpServer(expiresIn ? { expiresIn } : {});
  t.after(() => oauth.close());
  const v = await startTokenVault(t, vault);
  const store = new McpOAuthVault({ dataDir });
  const server = {
    id: "srv-1",
    name: "docs",
    url: oauth.url,
    transport: "http",
    auth: "oauth",
    oauthScope: null,
  };
  const tokens = wrap ? wrap(v, store, server) : v.backend;
  const logins = new McpLoginVault({
    store,
    tokens,
    forwarderSocket: v.forwarderSocket,
    log,
  });
  const agentpier = new AgentPierMcpOAuth({ dataDir, vault: store, logins });
  const servers = {
    get: (id) => (id === server.id ? server : null),
    definitions: () => [server],
    oauthMemory: () => ({ everConnected: false }),
  };
  const holders = new McpOAuthHolders({
    legacy: {
      definition: (id) => servers.get(id),
      decorate: async (list) => list,
      invalidate: () => {},
      resetBackoff: async () => {},
    },
    agentpier,
    servers,
    redirectUrl: () => redirectUrl,
    reapply: async () => {},
    warn: () => {},
  });
  const start = () =>
    holders.start(server.id, { requestOrigin: "http://127.0.0.1:4380" });
  const finish = async (started) => {
    const callback = await approve(started.authorizationUrl);
    return holders.complete(Object.fromEntries(callback.searchParams));
  };
  const login = async () => finish(await start());
  // A login as a file, made without the login vault.
  const fileLogin = async () => {
    const plain = new AgentPierMcpOAuth({ dataDir, vault: store });
    const started = await plain.start(server, { redirectUrl });
    const callback = await approve(started.authorizationUrl);
    await plain.complete(
      plain.take(callback.searchParams.get("state")),
      server,
      callback.searchParams.get("code"),
    );
  };
  const oauthRecords = async () =>
    (await v.backend.list()).filter((record) => record.kind === "oauth");
  return {
    dataDir,
    oauth,
    v,
    store,
    server,
    tokens,
    logins,
    agentpier,
    holders,
    start,
    finish,
    login,
    fileLogin,
    oauthRecords,
  };
}

test("a login goes into the vault and leaves a marker", async (t) => {
  const { store, server, logins, login, tokens } = await setup(t);
  assert.deepEqual(await login(), { serverId: "srv-1", result: "connected" });
  const record = store.get(server.id);
  assert.ok(loginRef(record));
  assert.equal(record.tokens, undefined);
  assert.equal(record.obtainedAt, undefined);
  assert.equal(record.held, true);
  assert.ok(record.grant.tokenEndpoint);
  assert.equal(
    (await tokens.list()).find((r) => r.ref === loginRef(record)).kind,
    "oauth",
  );
  assert.equal(logins.vaulted(server.id), true);
  const status = await logins.status(server);
  assert.equal(status.oauthStorage, "vault");
  assert.equal(status.oauthStatus, "connected");
  assert.equal(status.oauthFileReason, null);
  assert.ok(Date.parse(status.oauthExpiresAt) > Date.now());
  assert.deepEqual(await logins.target(server), {
    refs: [loginRef(record)],
    origin: new URL(server.url).origin,
    socket: logins.forwarderSocket,
  });
});

test("a failed put leaves the login a file", async (t) => {
  const { store, server, v, agentpier, start, finish, logins, oauthRecords } =
    await setup(t);
  const started = await start();
  await v.stop();
  assert.deepEqual(await finish(started), { serverId: "srv-1", result: "connected" });
  const record = store.get(server.id);
  assert.equal(loginRef(record), null);
  assert.ok(record.tokens.access_token);
  assert.equal(logins.vaulted(server.id), false);
  const fileStatus = await agentpier.status(server);
  assert.equal(fileStatus.oauthStatus, "connected");
  assert.equal(fileStatus.oauthStorage, "file");
  assert.equal(fileStatus.oauthFileReason, "vault-unreachable");
  // Once the vault is back the same login moves, and it is the only record.
  await v.restart();
  assert.equal(await logins.seal(server.id), "vault");
  const ref = loginRef(store.get(server.id));
  assert.ok(ref);
  assert.deepEqual(
    (await oauthRecords()).map((r) => r.ref),
    [ref],
  );
  assert.equal((await agentpier.status(server)).oauthFileReason, null);

  // A full vault: a wrapper answers the daemon's `limit` refusal.
  const full = await setup(t, {
    tokens: (vv) =>
      Object.assign(Object.create(vv.backend), {
        async putLogin() {
          throw Object.assign(codedError("SSH_VAULT_REFUSED"), { reason: "limit" });
        },
      }),
  });
  await full.login();
  assert.equal(loginRef(full.store.get(full.server.id)), null);
  const status = await full.agentpier.status(full.server);
  assert.equal(status.oauthStatus, "connected");
  assert.equal(status.oauthStorage, "file");
  assert.equal(status.oauthFileReason, "vault-full");
  assert.deepEqual(await full.oauthRecords(), []);
});

test("a put the vault does not prove leaves no record", async (t) => {
  const puts = [];
  const { store, server, agentpier, login, oauthRecords } = await setup(t, {
    // The put lands; the list that should prove it fails once.
    tokens: (v) => {
      let failing = false;
      return Object.assign(Object.create(v.backend), {
        async putLogin(binding, pair) {
          const ref = await v.backend.putLogin(binding, pair);
          puts.push(ref);
          failing = true;
          return ref;
        },
        async list() {
          if (failing) {
            failing = false;
            throw codedError("SSH_VAULT_UNREACHABLE");
          }
          return v.backend.list();
        },
      });
    },
  });
  await login();
  assert.equal(puts.length, 1);
  assert.ok(puts[0]);
  // The record just put went again; the login stays a file.
  assert.deepEqual(await oauthRecords(), []);
  const record = store.get(server.id);
  assert.equal(loginRef(record), null);
  assert.ok(record.tokens.refresh_token);
  const status = await agentpier.status(server);
  assert.equal(status.oauthStatus, "connected");
  assert.equal(status.oauthStorage, "file");
  assert.equal(status.oauthFileReason, "vault-unreachable");
});

test("a refused put leaves the login a file and names the server", async (t) => {
  const refusals = [
    async () => null,
    async () => {
      throw Object.assign(codedError("SSH_VAULT_REFUSED"), { reason: "bad-request" });
    },
  ];
  for (const refuse of refusals) {
    const warned = [];
    const { store, server, agentpier, login, oauthRecords } = await setup(t, {
      tokens: (v) => Object.assign(Object.create(v.backend), { putLogin: refuse }),
      log: { ...silent, warn: (line) => warned.push(line) },
    });
    await login();
    assert.equal(loginRef(store.get(server.id)), null);
    const status = await agentpier.status(server);
    assert.equal(status.oauthStorage, "file");
    assert.equal(status.oauthFileReason, "vault-refused");
    assert.deepEqual(await oauthRecords(), []);
    assert.deepEqual(warned, [
      "The OAuth login of MCP server srv-1 stays in a file (vault-refused).",
    ]);
  }
});

test("a login renewed during the put stays a file", async (t) => {
  const { store, server, logins, login, agentpier, oauthRecords } = await setup(t, {
    // The tokens change while the vault takes the login: the seal must refuse.
    tokens: (v, loginFile, definition) =>
      Object.assign(Object.create(v.backend), {
        async putLogin(binding, pair) {
          const ref = await v.backend.putLogin(binding, pair);
          const current = loginFile.get(definition.id);
          loginFile.patch(definition.id, {
            tokens: { ...current.tokens, access_token: renewedAccess },
          });
          return ref;
        },
      }),
  });
  await login();
  const record = store.get(server.id);
  assert.equal(loginRef(record), null);
  assert.equal(record.tokens.access_token, renewedAccess);
  assert.equal(logins.vaulted(server.id), false);
  assert.deepEqual(await oauthRecords(), []);
  const status = await agentpier.status(server);
  assert.equal(status.oauthStatus, "connected");
  assert.equal(status.oauthStorage, "file");
});

/** A server-side renewal of the file login of `server`, held at the token endpoint. */
function heldRenewal(
  { dataDir, store, logins, server },
  run = (renewing) =>
    renewing.token(server, { stale: store.get(server.id).tokens.access_token }),
) {
  let reached;
  const reachedEndpoint = new Promise((resolve) => (reached = resolve));
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const renewing = new AgentPierMcpOAuth({
    dataDir,
    vault: store,
    logins,
    fetch: async (url, init) => {
      if (url.pathname === "/token") {
        reached();
        await gate;
      }
      return fetch(url, init);
    },
  });
  const renewal = run(renewing);
  renewal.catch(() => {});
  return { renewal, reachedEndpoint, release };
}

test("a login is not sealed while the server renews it", async (t) => {
  const s = await setup(t);
  const { store, server, logins, fileLogin, oauthRecords } = s;
  await fileLogin();
  const { renewal, reachedEndpoint, release } = heldRenewal(s);
  await reachedEndpoint;
  // The seal is refused: the record just put goes, and the login stays a file.
  assert.equal(await logins.seal(server.id), "file");
  assert.equal(loginRef(store.get(server.id)), null);
  assert.ok(store.get(server.id).tokens.refresh_token);
  assert.deepEqual(await oauthRecords(), []);
  release();
  // After the renewal the renewed login moves through the usual seal.
  await assert.rejects(renewal, { code: "IN_VAULT" });
  const ref = loginRef(store.get(server.id));
  assert.ok(ref);
  assert.deepEqual(
    (await oauthRecords()).map((r) => r.ref),
    [ref],
  );
});

test("a start that renews a file login moves it", async (t) => {
  const { store, server, start, fileLogin, oauthRecords } = await setup(t);
  await fileLogin();
  assert.deepEqual(await start(), { connected: true });
  const ref = loginRef(store.get(server.id));
  assert.ok(ref);
  assert.deepEqual(
    (await oauthRecords()).map((r) => r.ref),
    [ref],
  );
});

test("a start that renews is a server-side renewal too", async (t) => {
  const s = await setup(t);
  const { store, server, logins, fileLogin, oauthRecords } = s;
  await fileLogin();
  const { renewal, reachedEndpoint, release } = heldRenewal(s, (renewing) =>
    renewing.start(server, { redirectUrl }),
  );
  await reachedEndpoint;
  assert.equal(await logins.seal(server.id), "file");
  assert.equal(loginRef(store.get(server.id)), null);
  assert.deepEqual(await oauthRecords(), []);
  release();
  assert.deepEqual(await renewal, { connected: true });
  const ref = loginRef(store.get(server.id));
  assert.ok(ref);
  assert.deepEqual(
    (await oauthRecords()).map((r) => r.ref),
    [ref],
  );
});

test("a renewal that lands after the seal makes the file authoritative again", async (t) => {
  const s = await setup(t);
  const { store, server, fileLogin, oauthRecords, oauth, v } = s;
  await fileLogin();
  const firstRefresh = store.get(server.id).tokens.refresh_token;
  const { renewal, reachedEndpoint, release } = heldRenewal(s);
  await reachedEndpoint;
  // A seal no longer lands here; the marker is written straight into the file, with
  // the vault record of the refresh token being rotated, to keep the defence covered.
  const record = store.get(server.id);
  const sealedRef = await v.backend.putLogin(loginBinding(record), loginTokens(record));
  store.patch(server.id, {
    tokens: undefined,
    obtainedAt: undefined,
    vault: { ref: sealedRef },
  });
  assert.equal(loginRef(store.get(server.id)), sealedRef);
  release();
  // The renewal's tokens land over the marker: the server holds the live pair again,
  // the record with the dead refresh token goes, and the login moves anew.
  await assert.rejects(renewal, { code: "IN_VAULT" });
  const records = await oauthRecords();
  assert.ok(!records.some((r) => r.ref === sealedRef));
  const nextRef = loginRef(store.get(server.id));
  assert.ok(nextRef);
  assert.notEqual(nextRef, sealedRef);
  assert.deepEqual(
    records.map((r) => r.ref),
    [nextRef],
  );
  assert.equal(records[0].state, "ok");
  // The renewal rotated the refresh token the vault got first.
  const refreshes = oauth.log.filter(
    (e) => e.path === "/token" && e.grant === "refresh_token",
  );
  assert.equal(refreshes.length, 1);
  assert.equal(refreshes[0].refused, undefined);
  const refused = await fetch(new URL("/token", oauth.origin), {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: firstRefresh,
      client_id: store.get(server.id).client.info.client_id,
    }),
  });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error, "invalid_grant");
});

test("a login re-registered during the put stays a file", async (t) => {
  const { store, server, login, oauthRecords } = await setup(t, {
    // The client registration changes while the vault takes the login.
    tokens: (v, loginFile, definition) =>
      Object.assign(Object.create(v.backend), {
        async putLogin(binding, pair) {
          const ref = await v.backend.putLogin(binding, pair);
          const { client } = loginFile.get(definition.id);
          loginFile.patch(definition.id, {
            client: { ...client, info: { ...client.info, client_id: "another-client" } },
          });
          return ref;
        },
      }),
  });
  await login();
  const record = store.get(server.id);
  assert.equal(loginRef(record), null);
  assert.ok(record.tokens.access_token);
  assert.equal(record.client.info.client_id, "another-client");
  assert.deepEqual(await oauthRecords(), []);
});

test("tokens win over a stale marker", async (t) => {
  const { store, server, logins, agentpier, fileLogin, oauthRecords, v } = await setup(t);
  await fileLogin();
  const record = store.get(server.id);
  // An older AgentPier's vault record, still named beside a newer file login.
  const staleRef = await v.backend.putLogin(loginBinding(record), loginTokens(record));
  store.patch(server.id, { vault: { ref: staleRef } });
  assert.equal(staleLoginRef(store.get(server.id)), staleRef);
  assert.equal(logins.vaulted(server.id), false);
  assert.equal((await logins.status(server)).oauthStorage, "file");
  assert.deepEqual(await logins.tokenStore().markers(), []);
  assert.equal(await agentpier.token(server), record.tokens.access_token);
  // Sealed anew: the stale record goes.
  assert.equal(await logins.seal(server.id), "vault");
  const ref = loginRef(store.get(server.id));
  assert.notEqual(ref, staleRef);
  assert.deepEqual(
    (await oauthRecords()).map((r) => r.ref),
    [ref],
  );
});

test("an older vault keeps logins as files", async (t) => {
  const { store, server, login, agentpier, oauthRecords } = await setup(t);
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 7 };
  });
  keepAccessProtocol(t);
  await login();
  assert.equal(loginRef(store.get(server.id)), null);
  const status = await agentpier.status(server);
  assert.equal(status.oauthStatus, "connected");
  assert.equal(status.oauthStorage, "file");
  assert.equal(status.oauthFileReason, "update-needed");
  t.mock.restoreAll();
  assert.deepEqual(await oauthRecords(), []);
});

test("a marker on a vault too old for logins needs an update", async (t) => {
  const { store, server, logins, login, tokens } = await setup(t);
  await login();
  assert.ok(loginRef(store.get(server.id)));
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 7 };
  });
  keepAccessProtocol(t);
  await tokens.list();
  assert.equal(await logins.target(server), "update-needed");
  logins.noteRelogin(server.id);
  assert.deepEqual(await logins.status(server), {
    oauthStatus: "unknown",
    oauthStorage: "missing",
    oauthFileReason: "update-needed",
  });
  t.mock.restoreAll();
});

test("an expiry beyond the date range never breaks the status", async (t) => {
  const { server, login, holders } = await setup(t, {
    tokens: (v) =>
      Object.assign(Object.create(v.backend), {
        record(ref) {
          const entry = v.backend.record(ref);
          return entry && { ...entry, expiresAt: 9e15 };
        },
      }),
  });
  await login();
  const [decorated] = await holders.decorate([server]);
  assert.equal(decorated.oauthStatus, "connected");
  assert.equal(decorated.oauthStorage, "vault");
  assert.equal(Object.hasOwn(decorated, "oauthExpiresAt"), false);
});

test("ineligible logins stay files with their reason", async (t) => {
  const { store, server, logins, fileLogin, agentpier, oauthRecords } = await setup(t);
  await fileLogin();
  const tokens = { ...store.get(server.id).tokens };
  delete tokens.refresh_token;
  store.patch(server.id, { tokens });
  assert.equal(await logins.seal(server.id), "file");
  assert.equal(loginRef(store.get(server.id)), null);
  const status = await agentpier.status(server);
  assert.equal(status.oauthStorage, "file");
  assert.equal(status.oauthFileReason, "no-refresh");
  assert.deepEqual(await oauthRecords(), []);
  // The adapter counts it outside the vault's limits.
  const [entry] = logins.tokenStore().plaintext();
  assert.equal(entry.id, server.id);
  assert.equal(entry.placement, null);
});

test("a marker without a serving vault is missing", async (t) => {
  const { store, server, v, logins, login } = await setup(t);
  await login();
  const ref = loginRef(store.get(server.id));

  // File mode (or no token backend) with a marker.
  for (const tokens of [createFileTokenBackend(), null]) {
    const fileMode = new McpLoginVault({ store, tokens, log: silent });
    assert.equal(fileMode.vaulted(server.id), true);
    assert.deepEqual(await fileMode.status(server), {
      oauthStatus: "unknown",
      oauthStorage: "missing",
      oauthFileReason: "no-vault",
    });
    assert.equal(await fileMode.target(server), "no-vault");
    assert.equal(await fileMode.seal(server.id), "file");
    assert.equal(loginRef(store.get(server.id)), ref);
  }

  // The vault lacks the record.
  await v.backend.remove(ref);
  assert.deepEqual(await logins.status(server), {
    oauthStatus: "login-required",
    oauthStorage: "missing",
    oauthFileReason: null,
  });
  assert.equal(await logins.target(server), "missing");
  // Another definition of the server (its URL changed) never reaches the record.
  assert.equal(await logins.target({ ...server, url: `${server.url}/other` }), "missing");

  // The daemon stopped, and this backend never listed.
  await v.stop();
  const unlisted = new McpLoginVault({
    store,
    tokens: createVaultTokenBackend({ socket: v.agentSocket }),
    forwarderSocket: v.forwarderSocket,
    log: silent,
  });
  assert.deepEqual(await unlisted.status(server), {
    oauthStatus: "unknown",
    oauthStorage: "missing",
    oauthFileReason: "vault-unreachable",
  });
  assert.equal(await unlisted.target(server), "no-vault");
  // A marker never falls back to a file.
  assert.equal(loginRef(store.get(server.id)), ref);
});

test("a marker reads as unreachable while the vault stops answering", async (t) => {
  const { store, server, v, login } = await setup(t);
  await login();
  const ref = loginRef(store.get(server.id));
  let clock = Date.now();
  const logins = new McpLoginVault({
    store,
    tokens: v.backend,
    forwarderSocket: v.forwarderSocket,
    log: silent,
    now: () => clock,
  });
  const unreachable = {
    oauthStatus: "unknown",
    oauthStorage: "missing",
    oauthFileReason: "vault-unreachable",
  };
  assert.equal((await logins.status(server)).oauthStatus, "connected");

  // The last list held the record; a failed list never keeps it "connected".
  await v.stop();
  clock += 6000;
  assert.deepEqual(await logins.status(server), unreachable);
  // Within the list's 5 s the failure stands without asking again.
  await v.restart();
  clock += 1000;
  assert.deepEqual(await logins.status(server), unreachable);
  // The next list that succeeds reads the vault again.
  clock += 5000;
  assert.equal((await logins.status(server)).oauthStatus, "connected");
  assert.equal(loginRef(store.get(server.id)), ref);
});

test("relogin in the vault reads as login required", async (t) => {
  // Access tokens of 30 s: the forward renews first (renew window 60 s).
  const { store, server, v, oauth, logins, login } = await setup(t, { expiresIn: 30 });
  await login();
  const ref = loginRef(store.get(server.id));
  assert.equal((await logins.status(server)).oauthStatus, "connected");
  oauth.revokeRefreshTokens();
  await assert.rejects(
    v.backend.access(ref).fetchImpl(server.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
    { reason: "relogin" },
  );
  logins.noteRelogin(server.id);
  assert.deepEqual(await logins.status(server), {
    oauthStatus: "login-required",
    oauthStorage: "vault",
    oauthFileReason: null,
  });
  // Still the vault's login: the server never renews it, and never reads it as a file.
  assert.equal(loginRef(store.get(server.id)), ref);
});

test("logout and removal delete the record", async (t) => {
  const { store, server, holders, login, oauthRecords } = await setup(t);
  await login();
  const ref = loginRef(store.get(server.id));
  await holders.logout(server.id);
  assert.ok(!(await oauthRecords()).some((r) => r.ref === ref));
  const record = store.get(server.id);
  assert.equal(record.held, true);
  assert.equal(record.vault, undefined);
  assert.equal(record.tokens, undefined);
  assert.equal((await holders.decorate([server]))[0].oauthStatus, "login-required");

  await login();
  const next = loginRef(store.get(server.id));
  assert.ok(next);
  await holders.beforeRemove(server.id);
  assert.equal(store.get(server.id), null);
  assert.deepEqual(await oauthRecords(), []);
});

test("a logout while the vault is away leaves its record for the reconciliation", async (t) => {
  const { store, server, holders, v, login, oauthRecords } = await setup(t);
  await login();
  const ref = loginRef(store.get(server.id));
  await v.stop();
  // The logout still ends the login here; the record cannot go yet.
  await holders.logout(server.id);
  const record = store.get(server.id);
  assert.equal(record.held, true);
  assert.equal(record.vault, undefined);
  assert.equal(record.tokens, undefined);
  assert.equal((await holders.decorate([server]))[0].oauthStatus, "login-required");
  await v.restart();
  // No marker names it any more: the next start's reconciliation removes it.
  assert.deepEqual(
    (await oauthRecords()).map((r) => r.ref),
    [ref],
  );
});

test("a changed URL needs a new login", async (t) => {
  const { store, server, holders, logins, login, oauthRecords } = await setup(t);
  await login();
  assert.ok(loginRef(store.get(server.id)));
  const moved = { ...server, url: `${server.url}/moved` };
  await holders.beforeUpdate(server.id, { before: server, after: moved });
  assert.equal(store.get(server.id), null);
  assert.deepEqual(await oauthRecords(), []);
  assert.equal(await logins.target(moved), null);
});

test("a new login replaces the record", async (t) => {
  const { store, server, login, oauthRecords } = await setup(t);
  await login();
  const first = loginRef(store.get(server.id));
  await login();
  const second = loginRef(store.get(server.id));
  assert.ok(second);
  assert.notEqual(second, first);
  assert.deepEqual(
    (await oauthRecords()).map((r) => r.ref),
    [second],
  );
});

test("the decorated list carries the storage fields", async (t) => {
  const { server, holders, login } = await setup(t);
  await login();
  const [decorated] = await holders.decorate([server]);
  assert.equal(decorated.oauthHolder, "agentpier");
  assert.equal(decorated.oauthStatus, "connected");
  assert.equal(decorated.oauthStorage, "vault");
  assert.equal(decorated.oauthFileReason, null);
  assert.ok(decorated.oauthExpiresAt);
});

test("the adapter names markers and file logins and takes a login back in", async (t) => {
  const { store, server, logins, login, fileLogin } = await setup(t);
  await fileLogin();
  const [entry] = logins.tokenStore().plaintext();
  assert.equal(entry.id, server.id);
  assert.equal(entry.origin, new URL(server.url).origin);
  assert.deepEqual(entry.placement, OAUTH_PLACEMENT);
  assert.equal(entry.secret, store.get(server.id).tokens.access_token);
  assert.deepEqual(await logins.tokenStore().markers(), []);

  assert.equal(await logins.seal(server.id), "vault");
  const ref = loginRef(store.get(server.id));
  const adapter = logins.tokenStore();
  assert.equal(adapter.kind, "oauth");
  assert.deepEqual(await adapter.markers(), [ref]);
  assert.deepEqual(await adapter.markerGroups(), [[ref]]);
  assert.deepEqual(adapter.plaintext(), []);
  assert.equal(adapter.commit(), false);

  // File mode takes an exported record back in.
  const { grant, client } = store.get(server.id);
  const exported = {
    ref,
    kind: "oauth",
    origin: new URL(server.url).origin,
    tokenEndpoint: grant.tokenEndpoint,
    clientId: client.info.client_id,
    ...(grant.resource && { resource: grant.resource }),
    expiresAt: Date.now() + 120_000,
    generation: 3,
    state: "ok",
    access: renewedAccess,
    refresh: "plain-words-renewed-refresh",
  };
  assert.equal(
    adapter.takeIn("0b7c1f4e-1111-4a2b-8c3d-000000000009", undefined, exported),
    false,
  );
  assert.equal(adapter.takeIn(ref, undefined, exported), true);
  const record = store.get(server.id);
  assert.equal(loginRef(record), null);
  assert.equal(record.tokens.access_token, renewedAccess);
  assert.equal(record.tokens.token_type, "Bearer");
  assert.ok(record.tokens.expires_in > 100 && record.tokens.expires_in <= 120);

  // The exported tokens are made up: a new login moves into the vault again.
  await login();
  // An exported login the vault could no longer renew clears the marker only.
  const relogin = loginRef(store.get(server.id));
  assert.equal(
    adapter.takeIn(relogin, undefined, { ...exported, ref: relogin, state: "relogin" }),
    true,
  );
  const cleared = store.get(server.id);
  assert.equal(cleared.vault, undefined);
  assert.equal(cleared.tokens, undefined);
  assert.equal(cleared.held, true);
});
