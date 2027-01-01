// GitHub connection tokens at the server start (server/application/github-vault-wiring.js
// inside vault-token-wiring.js): the move of every plaintext token into one vault record
// per origin, the reconciliation of stray records, the status counts per connection and
// the take-in of exported records in file mode. Against the real vault daemon
// (unprivileged, temporary folders), the real stores and a loopback fake GitHub that
// `originFor` maps every logical origin to.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import { MutationBarrier } from "../../server/application/mutation-barrier.js";
import { wireGithubVault } from "../../server/application/github-vault-wiring.js";
import { wireVaultTokens } from "../../server/application/vault-token-wiring.js";
import {
  GITHUB_KIND,
  GITHUB_PLACEMENT,
  basicSecret,
  githubOrigins,
} from "../../server/features/repositories/github-token-vault.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { createFileKeyBackend } from "../../server/features/ssh/key-backend-file.js";
import { createVaultBackend } from "../../server/features/ssh/key-backend-vault.js";
import { createVaultTokenBackend } from "../../server/features/ssh/token-backend.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { wireSshVault } from "../../server/features/ssh/vault-status.js";
import { takeInExportedTokens } from "../../server/features/ssh/vault-token-move.js";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import {
  keepAccessProtocol,
  startTokenVault,
} from "../helpers/vault-token-backend-fixture.js";
import {
  PLANE_KEY,
  collector,
  dataFolder,
  filesBelow,
  seedFileMode,
} from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const CORP = "https://git.corp.example";
const DOWN = "https://down.corp.example";
const GITHUB = "https://github.com";
const TOKENS = ["ghp_abc", "ghp_def", "ghp_ghi"];

function listen(server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(() => {
        for (const socket of sockets) socket.destroy();
        return new Promise((done) => server.close(() => done()));
      }),
    ),
  );
}

// A fake GitHub: GET /user (github.com) and /api/v3/user (Enterprise Server) answer 200
// for the Basic value of a known token.
async function fakeGithub(t) {
  const fake = { authorizations: [] };
  const server = http.createServer((req, res) => {
    fake.authorizations.push(req.headers.authorization ?? null);
    const known = TOKENS.some(
      (token) => req.headers.authorization === `Basic ${basicSecret(token)}`,
    );
    if (!["/user", "/api/v3/user"].includes(req.url) || !known) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end("{}");
    }
    res.writeHead(200, { "content-type": "application/json", "x-oauth-scopes": "repo" });
    res.end(JSON.stringify({ login: "octo" }));
  });
  t.after(await listen(server));
  fake.origin = `http://127.0.0.1:${server.address().port}`;
  return fake;
}

// A loopback port nothing listens on.
async function closedOrigin() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

// A loopback server that accepts every request and never answers it; `most()` is how
// many waited at the same time at most.
async function silentOrigin(t) {
  let waiting = 0;
  let most = 0;
  const server = http.createServer((request, response) => {
    most = Math.max(most, ++waiting);
    response.once("close", () => (waiting -= 1));
  });
  t.after(await listen(server));
  return { url: `http://127.0.0.1:${server.address().port}`, most: () => most };
}

/**
 * The services a start has when wireVaultTokens runs, with GitHub connections written
 * in file mode: one to an Enterprise Server (2 origins) and one to github.com (4).
 * `others` also seeds the Plane, Telegram and speech tokens. `down` adds a connection
 * whose host the vault cannot reach, `hang` that many whose host accepts the connection
 * and never answers.
 */
async function start(t, { mode = "vault", others = false, down = false, hang = 0 } = {}) {
  const dataDir = dataFolder(t, "ap-gvm-");
  if (others) seedFileMode(dataDir);
  const fake = await fakeGithub(t);
  const closed = down ? await closedOrigin() : null;
  const silent = hang ? await silentOrigin(t) : null;
  const repositories = new RepositoryStore({ dataDir, home: dataDir });
  t.after(() => repositories.close());
  const ids = [
    repositories.createCredential({ name: "Corp", host: CORP, token: TOKENS[0] }).id,
    repositories.createCredential({ name: "Hub", host: GITHUB, token: TOKENS[1] }).id,
  ];
  if (down)
    ids.push(
      repositories.createCredential({ name: "Down", host: DOWN, token: TOKENS[2] }).id,
    );
  for (let index = 1; index <= hang; index += 1)
    ids.push(
      repositories.createCredential({
        name: `Hang ${index}`,
        host: `https://hang${index}.corp.example`,
        token: `ghp_hang${index}`,
      }).id,
    );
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
    repositories,
  };
  services.sshVault = await wireSshVault(
    { dataDir },
    { store: { keyBackend, keyStore: { raw: () => [] } } },
    () => services.live,
    { log, env: {} },
  );
  services.ticketStore = new TicketStore({
    dataDir,
    tokens: services.sshVault.tokenBackend,
  });
  const originFor = (origin) => {
    if (closed && origin.includes("down.")) return closed;
    if (silent && origin.includes("hang")) return silent.url;
    return fake.origin;
  };
  // A broker (none while no forwarder path is wired) keeps its gh sockets below a
  // temporary home, never sends a request itself, and is closed with the test.
  const brokerHome = fs.mkdtempSync("/tmp/apgh-");
  t.after(() => fs.rmSync(brokerHome, { recursive: true, force: true }));
  const brokerSeams = {
    home: brokerHome,
    directRequest: () => {
      throw new Error("the GitHub broker sends no request in this test");
    },
  };
  const brokers = new Set();
  t.after(() => Promise.all([...brokers].map((broker) => broker.close())));
  const tracked = (wired) => {
    if (services.githubBroker) brokers.add(services.githubBroker);
    return wired;
  };
  const readSecret = (id) =>
    JSON.parse(fs.readFileSync(repositories.secretFile(id), "utf8"));
  const githubRecords = async () =>
    (await v.backend.list()).filter((record) => record.kind === GITHUB_KIND);
  return {
    dataDir,
    v,
    fake,
    services,
    repositories,
    ids,
    log,
    readSecret,
    githubRecords,
    originFor,
    silent,
    wire: async () =>
      tracked(await wireVaultTokens(services, { log, originFor, brokerSeams })),
    // wireGithubVault as the start's token step calls it.
    wireGithub: (options = {}) =>
      tracked(wireGithubVault(services, { log, brokerSeams, ...options })),
  };
}

const tokenFields = (read) => ({
  tokensInVault: read.tokensInVault,
  tokensNeedingAttention: read.tokensNeedingAttention,
  tokensLeftAsFiles: read.tokensLeftAsFiles,
  tokensFileReason: read.tokensFileReason,
});

// No token and no Basic value in any file of the data folder or any log line.
function assertNoSecrets(s, tokens = TOKENS) {
  const values = tokens.flatMap((token) => [token, basicSecret(token)]);
  for (const { file, bytes } of filesBelow(s.dataDir))
    for (const value of values) assert.ok(!bytes.includes(value), file);
  for (const line of s.log.lines)
    for (const value of values) assert.ok(!line.includes(value), line);
}

test("the start moves every plaintext GitHub token and leaves markers only", async (t) => {
  const s = await start(t);
  await s.wire();
  for (const id of s.ids) assert.deepEqual(Object.keys(s.readSecret(id)), ["vaultRefs"]);
  assert.equal((await s.githubRecords()).length, 2 + 4);
  assert.deepEqual(
    Object.keys(s.readSecret(s.ids[1]).vaultRefs).sort(),
    githubOrigins(GITHUB).sort(),
  );
  for (const record of await s.githubRecords())
    assert.deepEqual(record.placement, GITHUB_PLACEMENT);
  // The check ran through the records before each marker was written.
  assert.deepEqual(s.fake.authorizations.sort(), [
    `Basic ${basicSecret(TOKENS[0])}`,
    `Basic ${basicSecret(TOKENS[1])}`,
  ]);
  const corp = s.repositories.credential(s.ids[0]);
  assert.equal(corp.tokenType, "classic");
  assert.equal(corp.tokenCheck.state, "valid");
  // The wiring hands the vault to the routes and the store.
  assert.equal(s.services.githubTokens, s.repositories.vault);
  assert.equal(s.services.githubTokens.view(corp).tokenStorage, "vault");
  const access = s.repositories.credentialAccess(s.ids[1], "https://api.github.com");
  assert.equal(access.token, null);
  assert.equal((await access.fetchImpl("https://api.github.com/user")).status, 200);
  assertNoSecrets(s);
  // A second start has nothing to move and keeps every record.
  const before = (await s.githubRecords()).map((record) => record.ref).sort();
  await s.wire();
  assert.deepEqual((await s.githubRecords()).map((record) => record.ref).sort(), before);
});

test("a crash after the puts leaves stray records the same start removes", async (t) => {
  const s = await start(t);
  // What a start that died after its puts left behind: records no marker names.
  const strays = [];
  for (const _origin of githubOrigins(CORP))
    strays.push(
      await s.v.backend.put(
        { kind: GITHUB_KIND, origin: s.fake.origin, placement: GITHUB_PLACEMENT },
        basicSecret(TOKENS[0]),
      ),
    );
  assert.equal(s.repositories.token(s.ids[0]), TOKENS[0]);
  await s.wire();
  const refs = (await s.githubRecords()).map((record) => record.ref);
  assert.equal(refs.length, 6);
  for (const stray of strays) assert.ok(!refs.includes(stray));
  const named = s.ids.flatMap((id) => Object.values(s.readSecret(id).vaultRefs));
  assert.deepEqual(refs.sort(), named.sort());
});

test("a connection whose host the vault cannot reach stays a file; the others move", async (t) => {
  const s = await start(t, { down: true });
  await s.wire();
  assert.deepEqual(Object.keys(s.readSecret(s.ids[0])), ["vaultRefs"]);
  assert.deepEqual(Object.keys(s.readSecret(s.ids[1])), ["vaultRefs"]);
  assert.deepEqual(s.readSecret(s.ids[2]), { token: TOKENS[2] });
  const down = s.repositories.credential(s.ids[2]);
  assert.equal(down.tokenFileReason, "host-unreachable");
  assert.equal(s.services.githubTokens.view(down).tokenFileReason, "host-unreachable");
  assert.equal((await s.githubRecords()).length, 6);
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 2,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 1,
    tokensFileReason: null,
  });
  assert.ok(s.log.lines.some((line) => line.includes("down.corp.example")));
  for (const line of s.log.lines)
    for (const token of TOKENS) assert.ok(!line.includes(token), line);
});

test("a protocol 3 vault moves plane tokens and leaves GitHub tokens with update-needed", async (t) => {
  const s = await start(t, { others: true });
  // The daemon speaks protocol 9; the reply is read as a protocol 3 vault's.
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 3 };
  });
  keepAccessProtocol(t);
  await s.wire();
  for (const id of s.ids)
    assert.equal(s.repositories.token(id), TOKENS[s.ids.indexOf(id)]);
  assert.deepEqual(await s.githubRecords(), []);
  assert.deepEqual(s.fake.authorizations, []);
  assert.equal((await s.v.backend.list()).length, 4);
  assert.equal(
    fs
      .readFileSync(
        path.join(
          s.dataDir,
          "ticket-source-secrets",
          `${s.services.ticketStore.connections[0].id}.json`,
        ),
        "utf8",
      )
      .includes(PLANE_KEY),
    false,
  );
  const corp = s.repositories.credential(s.ids[0]);
  assert.equal(s.services.githubTokens.view(corp).tokenFileReason, "update-needed");
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 4,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 2,
    tokensFileReason: "update-needed",
  });
  assert.ok(
    s.log.lines.includes(
      "2 GitHub tokens stay plaintext: the key vault takes no new GitHub tokens (update-needed).",
    ),
    s.log.lines.join("\n"),
  );
});

test("the status counts one token per connection, not per record", async (t) => {
  const s = await start(t);
  await s.wire();
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 2,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
});

test("a GitHub token too short for the vault stays a file and the status names outside-limits", async (t) => {
  const s = await start(t);
  const short = s.repositories.createCredential({
    name: "Short",
    host: "https://short.corp.example",
    token: "abc",
  }).id;
  await s.wire();
  assert.deepEqual(s.readSecret(short), { token: "abc" });
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 2,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 1,
    tokensFileReason: "outside-limits",
  });
});

test("a connection with one record missing in the vault needs attention once", async (t) => {
  const s = await start(t);
  await s.wire();
  const refs = Object.values(s.readSecret(s.ids[1]).vaultRefs);
  // Two records go behind the server's back (another client of the same vault).
  const other = createVaultTokenBackend({ socket: s.v.agentSocket, env: {} });
  await other.remove(refs[0]);
  await other.remove(refs[2]);
  await s.services.sshVault.tokenBackend.list();
  for (let i = 0; i < 200; i += 1) {
    if ((await s.services.sshVault.read()).tokensNeedingAttention) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 1,
    tokensNeedingAttention: 1,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
});

test("reconciliation removes github records no marker names and keeps them when repositories.json cannot be read", async (t) => {
  const s = await start(t);
  await s.wire();
  const stray = await s.v.backend.put(
    { kind: GITHUB_KIND, origin: s.fake.origin, placement: GITHUB_PLACEMENT },
    basicSecret("ghp_gone"),
  );
  // repositories.json that cannot be read: every github record stays.
  const file = path.join(s.dataDir, "repositories.json");
  const saved = fs.readFileSync(file);
  fs.writeFileSync(file, "{ not json");
  await s.wire();
  assert.ok((await s.githubRecords()).some((record) => record.ref === stray));
  assert.equal((await s.githubRecords()).length, 7);
  assert.ok(s.log.lines.some((line) => line.includes("kind github are kept")));
  // Readable again: the stray goes, the named records stay.
  fs.writeFileSync(file, saved);
  await s.wire();
  const refs = (await s.githubRecords()).map((record) => record.ref);
  assert.equal(refs.length, 6);
  assert.ok(!refs.includes(stray));
});

// File mode with one github.com connection whose secret file is the marker of 4 refs,
// and an export file per ref as scripts/vault-export-tokens.mjs writes it.
async function exported(t, secretOf = () => basicSecret("ghp_abc")) {
  const s = await start(t, { mode: "file" });
  const id = s.ids[1];
  const refs = githubOrigins(GITHUB).map(() => randomUUID());
  const vaultRefs = Object.fromEntries(githubOrigins(GITHUB).map((o, i) => [o, refs[i]]));
  fs.writeFileSync(s.repositories.secretFile(id), JSON.stringify({ vaultRefs }), {
    mode: 0o600,
  });
  const folder = path.join(s.dataDir, "vault-export", "http-tokens");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const names = [...refs].sort();
  for (const [origin, ref] of Object.entries(vaultRefs))
    fs.writeFileSync(
      path.join(folder, `${ref}.json`),
      JSON.stringify({
        version: 1,
        ref,
        kind: GITHUB_KIND,
        origin,
        placement: GITHUB_PLACEMENT,
        secret: secretOf(names.indexOf(ref)),
      }),
      { mode: 0o600 },
    );
  return { ...s, id, refs: names, folder };
}

test("take-in writes { token } back from any of a connection's exported records and deletes all of its files", async (t) => {
  const s = await exported(t);
  const { adapter } = s.wireGithub();
  const result = await takeInExportedTokens({
    dataDir: s.dataDir,
    adapters: [adapter],
    log: s.log,
  });
  assert.equal(result.taken, 4);
  assert.deepEqual(result.left, []);
  assert.deepEqual(s.readSecret(s.id), { token: "ghp_abc" });
  assert.equal(s.repositories.token(s.id), "ghp_abc");
  assert.equal(fs.existsSync(path.join(s.dataDir, "vault-export")), false);
  assert.deepEqual(await adapter.markers(), []);
});

test("a take-in interrupted after the first file takes the connection's other files in at the next start", async (t) => {
  // The last file carries another token: it stays.
  const s = await exported(t, (index) =>
    basicSecret(index === 3 ? "ghp_other" : "ghp_abc"),
  );
  // As a crash after the first file was written back and deleted.
  const first = { adapter: s.wireGithub().adapter, ref: s.refs[0] };
  assert.equal(await first.adapter.takeIn(first.ref, basicSecret("ghp_abc")), true);
  fs.rmSync(path.join(s.folder, `${first.ref}.json`));
  assert.deepEqual(s.readSecret(s.id), { token: "ghp_abc" });
  // The next start's adapter knows nothing of it.
  const { adapter } = s.wireGithub();
  const result = await takeInExportedTokens({
    dataDir: s.dataDir,
    adapters: [adapter],
    log: s.log,
  });
  assert.equal(result.taken, 2);
  assert.deepEqual(result.left, [`${s.refs[3]}.json`]);
  assert.deepEqual(fs.readdirSync(s.folder), [`${s.refs[3]}.json`]);
  assert.deepEqual(s.readSecret(s.id), { token: "ghp_abc" });
});

test("take-in refuses a record whose decoded token differs from the one already taken in", async (t) => {
  // The last file read carries another token.
  const s = await exported(t, (index) =>
    basicSecret(index === 3 ? "ghp_other" : "ghp_abc"),
  );
  // The start in file mode wires the adapter and takes the files in.
  await s.wire();
  assert.deepEqual(s.readSecret(s.id), { token: "ghp_abc" });
  assert.deepEqual(fs.readdirSync(s.folder), [`${s.refs[3]}.json`]);
  assert.ok(
    s.log.lines.some(
      (line) => line.includes(s.refs[3]) && line.includes("was not taken in"),
    ),
  );
  assert.equal(s.services.githubTokens, s.repositories.vault);
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
});

test("the adapter names every marker's refs, grouped per connection, and the plaintext per connection", async (t) => {
  const s = await start(t);
  const { adapter } = s.wireGithub();
  assert.equal(adapter.kind, GITHUB_KIND);
  const plaintext = await adapter.plaintext();
  assert.deepEqual(
    plaintext.map((entry) => [entry.id, entry.origin, entry.secret]),
    [
      [s.ids[0], CORP, basicSecret(TOKENS[0])],
      [s.ids[1], GITHUB, basicSecret(TOKENS[1])],
    ],
  );
  assert.deepEqual(await adapter.markers(), []);
  assert.equal(await adapter.commit(s.ids[0], randomUUID(), plaintext[0].secret), false);
  await s.wire();
  const groups = (await adapter.markerGroups()).map((group) => group.sort());
  const expected = s.ids.map((id) => Object.values(s.readSecret(id).vaultRefs).sort());
  assert.deepEqual(
    groups.sort((a, b) => a.length - b.length),
    expected.sort((a, b) => a.length - b.length),
  );
  assert.deepEqual((await adapter.markers()).sort(), expected.flat().sort());
  assert.deepEqual(await adapter.plaintext(), []);
});

test("a check that never ends leaves its token a file without holding the others up", async (t) => {
  const s = await start(t, { hang: 2 });
  const { move } = s.wireGithub({ originFor: s.originFor, moveTimeoutMs: 2500 });
  assert.deepEqual(await move(), { moved: 2, left: 2 });
  // The two silent hosts waited at the same time, not one after the other.
  assert.equal(s.silent.most(), 2);
  assert.deepEqual(Object.keys(s.readSecret(s.ids[0])), ["vaultRefs"]);
  assert.deepEqual(Object.keys(s.readSecret(s.ids[1])), ["vaultRefs"]);
  for (const [index, id] of s.ids.slice(2).entries()) {
    assert.deepEqual(s.readSecret(id), { token: `ghp_hang${index + 1}` });
    assert.equal(s.repositories.credential(id).tokenFileReason, "host-unreachable");
  }
  // Each moved connection's marker names exactly its own records, and no other
  // record is left in the vault.
  const records = await s.githubRecords();
  assert.equal(records.length, 2 + 4);
  for (const id of s.ids.slice(0, 2)) {
    const refs = Object.values(s.readSecret(id).vaultRefs);
    assert.equal(new Set(refs).size, refs.length);
    assert.ok(refs.every((ref) => records.some((record) => record.ref === ref)));
  }
  const access = s.repositories.credentialAccess(s.ids[1], "https://api.github.com");
  assert.equal((await access.fetchImpl("https://api.github.com/user")).status, 200);
  assert.equal(s.fake.authorizations.at(-1), `Basic ${basicSecret(TOKENS[1])}`);
});

test("a GitHub secret file that cannot be read stops neither the move, the other kinds' reconciliation nor the take-in", async (t) => {
  const s = await start(t, { others: true });
  // A stray Plane record and a stray GitHub record, as a crashed start leaves them.
  const plane = await s.v.backend.put(
    {
      kind: "plane",
      origin: "https://plane.example.test",
      placement: { in: "header", name: "x-api-key", prefix: "" },
    },
    "made-up-key",
  );
  const github = await s.v.backend.put(
    { kind: GITHUB_KIND, origin: s.fake.origin, placement: GITHUB_PLACEMENT },
    basicSecret("ghp_gone"),
  );
  fs.writeFileSync(s.repositories.secretFile(s.ids[0]), "{ not json");
  await s.wire();
  // The readable connection moved, the unreadable file is as it was.
  assert.deepEqual(Object.keys(s.readSecret(s.ids[1])), ["vaultRefs"]);
  assert.equal(
    fs.readFileSync(s.repositories.secretFile(s.ids[0]), "utf8"),
    "{ not json",
  );
  const refs = (await s.v.backend.list()).map((record) => record.ref);
  assert.ok(!refs.includes(plane), "the stray Plane record went");
  // While a secret file cannot be read no GitHub record goes.
  assert.ok(refs.includes(github), "the GitHub records stay");
  assert.equal((await s.githubRecords()).length, 4 + 1);
  assert.ok(s.log.lines.some((line) => line.includes("kind github are kept")));
  assert.ok(
    s.log.lines.some((line) => line.startsWith("1 GitHub token stays plaintext")),
  );
  assertNoSecrets(s);
});

test("take-in of a readable connection is not stopped by another's unreadable secret file", async (t) => {
  const s = await exported(t);
  fs.writeFileSync(s.repositories.secretFile(s.ids[0]), "{ not json");
  await s.wire();
  assert.deepEqual(s.readSecret(s.id), { token: "ghp_abc" });
  assert.equal(fs.existsSync(path.join(s.dataDir, "vault-export")), false);
});

test("a connection to a host the broker does not serve stays a file untouched, uncounted and unlogged", async (t) => {
  const s = await start(t);
  const odd = [
    ["Port", "https://ghe.example:8443"],
    ["Address", "https://10.0.0.5"],
    ["Single label", "https://ghe"],
    ["Local", "https://git.localhost"],
  ].map(
    ([name, host]) =>
      s.repositories.createCredential({ name, host, token: TOKENS[2] }).id,
  );
  const bytes = (id) => fs.readFileSync(s.repositories.secretFile(id));
  const before = odd.map((id) => [
    bytes(id),
    fs.statSync(s.repositories.secretFile(id)).mtimeMs,
  ]);
  await s.wire();
  for (const id of s.ids) assert.deepEqual(Object.keys(s.readSecret(id)), ["vaultRefs"]);
  for (const [index, id] of odd.entries()) {
    // Not written again.
    assert.deepEqual(bytes(id), before[index][0]);
    assert.equal(fs.statSync(s.repositories.secretFile(id)).mtimeMs, before[index][1]);
    const item = s.repositories.credential(id);
    assert.equal(item.tokenFileReason, undefined);
    const view = s.services.githubTokens.view(item);
    assert.deepEqual(
      [view.tokenStorage, view.tokenFileReason],
      ["file", "host-unsupported"],
    );
  }
  // Only the two served connections were checked, and only theirs are in the vault.
  assert.equal(s.fake.authorizations.length, 2);
  assert.equal((await s.githubRecords()).length, 2 + 4);
  // No restart moves them: the vault status does not count them as left.
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 2,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
  assert.ok(
    !s.log.lines.some((line) => line.includes("stay plaintext")),
    s.log.lines.join("\n"),
  );
  // Their files hold their token, as before; no other token is anywhere.
  assertNoSecrets(s, TOKENS.slice(0, 2));
});

test("a connection marked host-unsupported whose host is served moves at the next start", async (t) => {
  const s = await start(t);
  // What a save left when the rule did not serve this host.
  const id = s.repositories.createCredential(
    { name: "Served now", host: "https://served.corp.example", token: TOKENS[2] },
    { fileReason: "host-unsupported" },
  ).id;
  assert.equal(s.repositories.credential(id).tokenFileReason, "host-unsupported");
  await s.wire();
  assert.deepEqual(Object.keys(s.readSecret(id)), ["vaultRefs"]);
  const item = s.repositories.credential(id);
  assert.equal(item.tokenFileReason, undefined);
  assert.equal(s.services.githubTokens.view(item).tokenStorage, "vault");
});
