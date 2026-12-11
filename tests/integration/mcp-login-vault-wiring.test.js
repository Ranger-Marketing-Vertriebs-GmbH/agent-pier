// MCP OAuth logins at the server start's token step (server/application/
// vault-token-wiring.js with mcp-vault-wiring.js wireMcpLogins): the first start in
// vault mode moves every login it can into the key vault (the login file keeps a
// marker), a login moves whole or not at all, the move does not wait for the agent
// feature, records no marker names go, a vault too old for logins keeps them as files,
// a marker without its record needs attention, and file mode takes an exported login
// back in. Against the real vault daemon (unprivileged, temporary folders).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { MutationBarrier } from "../../server/application/mutation-barrier.js";
import { mcpLoginVaultFor } from "../../server/application/mcp-vault-wiring.js";
import { wireVaultTokens } from "../../server/application/vault-token-wiring.js";
import { McpOAuthVault } from "../../server/features/mcp-servers/mcp-oauth-agentpier.js";
import { loginRef } from "../../server/features/mcp-servers/mcp-login-rules.js";
import { createFileKeyBackend } from "../../server/features/ssh/key-backend-file.js";
import { createVaultBackend } from "../../server/features/ssh/key-backend-vault.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { wireSshVault } from "../../server/features/ssh/vault-status.js";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";
import { writeVaultTokens } from "../../scripts/vault-export-tokens.mjs";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import {
  keepAccessProtocol,
  startTokenVault,
} from "../helpers/vault-token-backend-fixture.js";
import { collector, dataFolder, seedFileMode } from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const firstAccess = "plain-words-first-access";
const firstRenewal = "plain-words-first-renewal";
const secondAccess = "plain-words-second-access";
const nextRenewal = "plain-words-next-renewal";
const WORDS = [firstAccess, firstRenewal, secondAccess, nextRenewal];
const serverUrl = "http://127.0.0.1:9513/mcp";
const endpointUrl = "http://127.0.0.1:9513/token";
const clientId = "agentpier-test-client";
const keys = () => ({ raw: () => [] });
const hour = 3_600_000;

/** A login record as the login file keeps it: tokens and grant, or a marker. */
function login(
  serverId,
  { grant = true, tokens = true, ref = null, refresh = true } = {},
) {
  return {
    serverId,
    name: serverId,
    url: serverUrl,
    held: true,
    client: { info: { client_id: clientId }, redirectUrl: "http://127.0.0.1/cb" },
    ...(grant && { grant: { tokenEndpoint: endpointUrl } }),
    ...(tokens && {
      tokens: {
        access_token: firstAccess,
        ...(refresh && { refresh_token: firstRenewal }),
        token_type: "Bearer",
        expires_in: 3600,
      },
      obtainedAt: Date.now(),
    }),
    ...(ref && { vault: { ref } }),
  };
}

/** The services a start has when wireVaultTokens runs, with `logins` in the file. */
// `text` replaces the file's content, `file: false` leaves it absent; `seed` writes the
// other stores' tokens in file mode first (an object: seedFileMode's options).
async function start(
  t,
  { mode = "vault", logins = [], text = null, file: present = true, seed = false } = {},
) {
  const dataDir = dataFolder(t, "ap-mlvw-");
  const file = path.join(dataDir, "model-logins", "mcp-oauth.json");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (present)
    fs.writeFileSync(file, text ?? JSON.stringify({ version: 1, servers: logins }), {
      mode: 0o600,
    });
  if (seed) seedFileMode(dataDir, seed === true ? {} : seed);
  const v = mode === "vault" ? await startTokenVault(t, vault) : null;
  const keyBackend = v
    ? Object.assign(createVaultBackend({ socket: v.agentSocket }), {
        enrollment: { socket: v.agentSocket, passwordlessSudo: false },
      })
    : createFileKeyBackend({ dataDir });
  const log = collector();
  const services = {
    config: { dataDir },
    mutationBarrier: new MutationBarrier(),
    live: { invalidate: () => {} },
    sshManagement: { store: { keyBackend } },
  };
  services.sshVault = await wireSshVault(
    { dataDir },
    { store: { keyBackend, keyStore: keys() } },
    () => services.live,
    { log, env: {} },
  );
  const tokens = services.sshVault.tokenBackend;
  services.ticketStore = new TicketStore({ dataDir, tokens });
  const wire = () => wireVaultTokens(services, { log });
  // The login file as a fresh start reads it.
  const saved = () => new McpOAuthVault({ dataDir });
  const oauthRecords = async () =>
    (await v.backend.list()).filter((record) => record.kind === "oauth");
  return { dataDir, file, v, services, tokens, log, wire, saved, oauthRecords };
}

const tokenFields = (read) => ({
  tokensInVault: read.tokensInVault,
  tokensNeedingAttention: read.tokensNeedingAttention,
  tokensLeftAsFiles: read.tokensLeftAsFiles,
  tokensFileReason: read.tokensFileReason,
});

// The agent feature switched on, as assistants.js wires it (what the token step reads).
function agentFeatureOn(services) {
  services.assistants = {
    runtime: { status: () => ({ availability: "ready" }) },
    store: { listAssistants: () => [] },
    config: { apply: async () => {} },
    admit: async (operation) => operation(),
  };
  services.assistantUpdates = { status: () => ({ recoveryRequired: false }) };
}

function noTokenBelow(s) {
  for (const line of s.log.lines)
    for (const word of WORDS) assert.equal(line.includes(word), false, line);
}

test("the first vault-mode start moves the logins", async (t) => {
  const s = await start(t, { logins: [login("srv-1")] });
  // The agent feature is on and built the host's login vault first (login-wiring.js).
  agentFeatureOn(s.services);
  const logins = mcpLoginVaultFor(s.services);
  await s.wire();
  assert.equal(s.services.mcpLoginVault, logins);
  const record = s.saved().get("srv-1");
  const ref = loginRef(record);
  assert.ok(ref);
  assert.equal(record.tokens, undefined);
  assert.equal(record.obtainedAt, undefined);
  assert.equal(logins.store.get("srv-1").vault.ref, ref);
  const [listed] = await s.oauthRecords();
  assert.equal(listed.ref, ref);
  assert.equal(listed.clientId, clientId);
  assert.equal(listed.tokenEndpoint, endpointUrl);
  const text = fs.readFileSync(s.file, "utf8");
  for (const word of WORDS) assert.equal(text.includes(word), false, word);
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 1,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
  // The next start moves nothing and keeps the record.
  await s.wire();
  assert.deepEqual(
    (await s.oauthRecords()).map((one) => one.ref),
    [ref],
  );
  noTokenBelow(s);
});

test("a login moves whole or not at all", async (t) => {
  const s = await start(t, { logins: [login("srv-1"), login("srv-2")] });
  const putLogin = s.tokens.putLogin;
  let puts = 0;
  let stray = null;
  // The vault stops right after the first put: its proof cannot be read.
  s.tokens.putLogin = async (...args) => {
    puts += 1;
    stray = await putLogin.apply(s.tokens, args);
    await s.v.stop();
    return stray;
  };
  await s.wire();
  // The run ended at the vault that did not answer: the second login was not tried.
  assert.equal(puts, 1);
  for (const id of ["srv-1", "srv-2"]) {
    const record = s.saved().get(id);
    assert.equal(loginRef(record), null, id);
    assert.equal(record.tokens.access_token, firstAccess, id);
  }
  assert.ok(
    s.log.lines.some((line) => /OAuth logins .* not reachable/.test(line)),
    s.log.lines.join("\n"),
  );
  // The next start moves both, and the stray record of the first try goes.
  s.tokens.putLogin = putLogin;
  await s.v.restart();
  await s.wire();
  const refs = ["srv-1", "srv-2"].map((id) => loginRef(s.saved().get(id)));
  assert.ok(refs.every(Boolean));
  assert.deepEqual(
    (await s.oauthRecords()).map((one) => one.ref).sort(),
    [...refs].sort(),
  );
  assert.equal(refs.includes(stray), false);
  noTokenBelow(s);
});

test("the move runs with the agent feature off", async (t) => {
  const s = await start(t, { logins: [login("srv-1")] });
  // No agent feature, and no login vault built before the token step.
  assert.equal(s.services.assistants, undefined);
  assert.equal(s.services.assistantMcpOAuth, undefined);
  assert.equal(s.services.mcpLoginVault, undefined);
  await s.wire();
  assert.equal(s.services.assistants, undefined);
  assert.ok(loginRef(s.saved().get("srv-1")));
  assert.equal((await s.oauthRecords()).length, 1);
});

test("the reconciliation waits for a login being sealed", async (t) => {
  const s = await start(t);
  const logins = mcpLoginVaultFor(s.services, { log: s.log });
  const putLogin = s.tokens.putLogin;
  let landed;
  const put = new Promise((resolve) => (landed = resolve));
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  // The record is in the vault; its proof and marker wait for the gate.
  s.tokens.putLogin = async (...args) => {
    const ref = await putLogin.apply(s.tokens, args);
    landed();
    await gate;
    return ref;
  };
  // A login completes (or the server renews one) while the token step runs: its
  // record is put before the reconciliation lists the vault, its marker not yet.
  const moveAll = logins.moveAll.bind(logins);
  let sealing = null;
  logins.moveAll = async () => {
    const result = await moveAll();
    logins.store.patch("srv-1", login("srv-1"));
    sealing = logins.seal("srv-1");
    await put;
    return result;
  };
  // The gate opens once the reconciliation asks for the markers.
  const tokenStore = logins.tokenStore.bind(logins);
  logins.tokenStore = () => {
    const adapter = tokenStore();
    return {
      ...adapter,
      markers: () => {
        const named = adapter.markers();
        release();
        return named;
      },
    };
  };
  await s.wire();
  assert.equal(await sealing, "vault");
  const ref = loginRef(s.saved().get("srv-1"));
  assert.ok(ref);
  assert.deepEqual(
    (await s.oauthRecords()).map((one) => one.ref),
    [ref],
  );
  noTokenBelow(s);
});

test("a login file that cannot be read leaves the other kinds their step", async (t) => {
  const s = await start(t, { text: "{ not json", seed: true });
  const binding = {
    origin: new URL(serverUrl).origin,
    tokenEndpoint: endpointUrl,
    clientId,
  };
  const kept = await s.tokens.putLogin(binding, {
    access: secondAccess,
    refresh: nextRenewal,
    expiresAt: Date.now() + hour,
  });
  await s.wire();
  // The other kinds moved; the oauth records are not touched.
  const records = await s.v.backend.list();
  assert.ok(records.some((record) => record.kind === "plane"));
  assert.deepEqual(
    records.filter((record) => record.kind === "oauth").map((record) => record.ref),
    [kept],
  );
  assert.equal(s.services.mcpLoginVault, undefined);
  assert.equal(fs.readFileSync(s.file, "utf8"), "{ not json");
  const lines = s.log.lines.filter((line) => /OAuth logins/.test(line));
  assert.deepEqual(lines, ["MCP OAuth logins could not be read at start (ERROR)."]);
  assert.equal(
    s.log.lines.some((line) => /could not be checked at start/.test(line)),
    false,
    s.log.lines.join("\n"),
  );
  assert.ok((await s.services.sshVault.read()).tokensInVault > 0);
  noTokenBelow(s);
});

test("a missing login file keeps the oauth records", async (t) => {
  const s = await start(t, { file: false });
  const binding = {
    origin: new URL(serverUrl).origin,
    tokenEndpoint: endpointUrl,
    clientId,
  };
  const kept = await s.tokens.putLogin(binding, {
    access: secondAccess,
    refresh: nextRenewal,
    expiresAt: Date.now() + hour,
  });
  await s.wire();
  assert.deepEqual(
    (await s.oauthRecords()).map((one) => one.ref),
    [kept],
  );
  assert.equal(fs.existsSync(s.file), false);
  // Without a line at every start.
  assert.equal(
    s.log.lines.some((line) => /oauth/i.test(line)),
    false,
    s.log.lines.join("\n"),
  );
  // A file without markers names none: the record goes.
  fs.writeFileSync(s.file, JSON.stringify({ version: 1, servers: [] }), { mode: 0o600 });
  await s.wire();
  assert.deepEqual(await s.oauthRecords(), []);
});

test("records no marker names are removed at start", async (t) => {
  const s = await start(t);
  const binding = {
    origin: new URL(serverUrl).origin,
    tokenEndpoint: endpointUrl,
    clientId,
  };
  const pair = {
    access: secondAccess,
    refresh: nextRenewal,
    expiresAt: Date.now() + hour,
  };
  // A record whose proof and cleanup both failed: put, and no marker written.
  const orphan = await s.tokens.putLogin(binding, pair);
  // A ref a file login still names beside its tokens (an older AgentPier's): no marker.
  const stale = await s.tokens.putLogin(binding, pair);
  const marked = await s.tokens.putLogin(binding, pair);
  fs.writeFileSync(
    s.file,
    JSON.stringify({
      version: 1,
      servers: [
        // Made before grants were recorded: it stays a file.
        login("srv-old", { grant: false, ref: stale }),
        login("srv-in", { tokens: false, ref: marked }),
      ],
    }),
    { mode: 0o600 },
  );
  await s.wire();
  assert.deepEqual(
    (await s.oauthRecords()).map((one) => one.ref),
    [marked],
  );
  assert.ok(![orphan, stale].includes(marked));
  const old = s.saved().get("srv-old");
  assert.equal(old.tokens.access_token, firstAccess);
  const status = await s.services.mcpLoginVault.status({ id: "srv-old", url: serverUrl });
  assert.equal(status.oauthFileReason, "endpoint-unknown");
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 1,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 1,
    tokensFileReason: "login-renewal",
  });
});

test("a login left as a file for its own reason names that the server says why", async (t) => {
  const s = await start(t, {
    logins: [login("srv-old", { grant: false }), login("srv-bare", { refresh: false })],
  });
  await s.wire();
  const status = await s.services.mcpLoginVault.status({
    id: "srv-bare",
    url: serverUrl,
  });
  assert.equal(status.oauthFileReason, "no-refresh");
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 2,
    tokensFileReason: "login-own-reason",
  });
});

test("a token outside the limits beside a waiting login still reads outside-limits", async (t) => {
  const s = await start(t, {
    logins: [login("srv-old", { grant: false })],
    // Outside the vault's printable range, which the ticket store itself accepts.
    seed: { planeKey: "plane-words-grüße" },
  });
  await s.wire();
  const fields = tokenFields(await s.services.sshVault.read());
  assert.equal(fields.tokensLeftAsFiles, 2);
  assert.equal(fields.tokensFileReason, "outside-limits");
});

test("an older vault keeps logins as files", async (t) => {
  const s = await start(t, { logins: [login("srv-1")] });
  // The daemon speaks protocol 9; the reply is read as a protocol 7 vault's.
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 7 };
  });
  keepAccessProtocol(t);
  await s.wire();
  assert.equal(s.saved().get("srv-1").tokens.access_token, firstAccess);
  assert.deepEqual(await s.oauthRecords(), []);
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 1,
    tokensFileReason: "update-needed",
  });
});

test("a marker without its record counts as needing attention", async (t) => {
  const s = await start(t, {
    logins: [login("srv-1", { tokens: false, ref: randomUUID() })],
  });
  await s.wire();
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 1,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
});

// An exported oauth record of `ref`, as scripts/vault.mjs export writes it.
function exportLogin(s, ref, state) {
  writeVaultTokens(
    { fs },
    {
      real: s.dataDir,
      owner: { uid: process.getuid(), gid: process.getgid() },
      records: [
        {
          ref,
          kind: "oauth",
          placement: { in: "header", name: "authorization", prefix: "Bearer " },
          origin: new URL(serverUrl).origin,
          tokenEndpoint: endpointUrl,
          clientId,
          expiresAt: Date.now() + 1_800_000,
          generation: 4,
          state,
          access: secondAccess,
          refresh: nextRenewal,
        },
      ],
    },
  );
}

test("file mode takes an exported login back in", async (t) => {
  const [inVault, relogin] = [randomUUID(), randomUUID()];
  const s = await start(t, {
    mode: "file",
    logins: [
      login("srv-1", { tokens: false, ref: inVault }),
      login("srv-2", { tokens: false, ref: relogin }),
    ],
  });
  exportLogin(s, inVault, "ok");
  exportLogin(s, relogin, "relogin");
  const before = Date.now();
  await s.wire();
  const taken = s.saved().get("srv-1");
  assert.equal(loginRef(taken), null);
  assert.equal(taken.vault, undefined);
  assert.equal(taken.tokens.access_token, secondAccess);
  assert.equal(taken.tokens.refresh_token, nextRenewal);
  assert.equal(taken.tokens.token_type, "Bearer");
  assert.ok(taken.tokens.expires_in > 1700 && taken.tokens.expires_in <= 1800);
  assert.ok(taken.obtainedAt >= before);
  // The vault needed a new login: the marker goes, without tokens.
  const cleared = s.saved().get("srv-2");
  assert.equal(cleared.vault, undefined);
  assert.equal(cleared.tokens, undefined);
  assert.equal(cleared.held, true);
  assert.equal(fs.existsSync(path.join(s.dataDir, "vault-export")), false);
  noTokenBelow(s);
});
