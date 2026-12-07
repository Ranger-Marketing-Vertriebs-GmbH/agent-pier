// A GitHub connection's token as vault records of kind "github", one per origin the
// connection needs, against the real vault daemon (unprivileged, temporary folders) and
// a loopback fake GitHub. `originFor` maps every logical origin to the fake.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import {
  GITHUB_KIND,
  GITHUB_PLACEMENT,
  GithubTokenVault,
  basicSecret,
  githubOrigins,
  tokenOfBasic,
} from "../../server/features/repositories/github-token-vault.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { validRef } from "../../server/features/ssh/vault-token-wire.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { environment, gitFixture } from "../helpers/repositories.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const HOST = "https://git.corp.example";
const input = { name: "Corp", host: HOST, token: "ghp_abc" };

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

// A fake GitHub Enterprise API: GET /api/v3/user answers 200 for the Basic value of a
// known token. `holdNext()` holds the next /user answer until the returned release runs.
async function fakeGithub(t, tokens = ["ghp_abc", "ghp_new"]) {
  const fake = { lastAuthorization: null, authorizations: [], held: null };
  const server = http.createServer((req, res) => {
    fake.lastAuthorization = req.headers.authorization ?? null;
    fake.authorizations.push(fake.lastAuthorization);
    const answer = () => {
      const known = tokens.some(
        (token) => req.headers.authorization === `Basic ${basicSecret(token)}`,
      );
      if (req.url !== "/api/v3/user" || !known) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end("{}");
      }
      res.writeHead(200, {
        "content-type": "application/json",
        "x-oauth-scopes": "repo",
      });
      res.end(JSON.stringify({ login: "octo" }));
    };
    if (fake.held) {
      const held = fake.held;
      fake.held = null;
      held.answer = answer;
      held.arrived();
      return;
    }
    answer();
  });
  t.after(await listen(server));
  fake.origin = `http://127.0.0.1:${server.address().port}`;
  fake.holdNext = () => {
    const held = {};
    held.reached = new Promise((resolve) => (held.arrived = resolve));
    fake.held = held;
    return held;
  };
  return fake;
}

// An HTTPS server with a certificate no one trusts: the vault answers "tls".
async function untrustedHttps(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-gtv-tls-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const made = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "key.pem",
      "-out",
      "cert.pem",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { cwd: dir, stdio: "ignore" },
  );
  assert.equal(made.status, 0);
  const server = https.createServer(
    {
      key: fs.readFileSync(path.join(dir, "key.pem")),
      cert: fs.readFileSync(path.join(dir, "cert.pem")),
    },
    (_req, res) => res.end("{}"),
  );
  t.after(await listen(server));
  return `https://127.0.0.1:${server.address().port}`;
}

// A loopback port nothing listens on.
async function closedOrigin() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

async function setup(t, { target, env, tokens: given } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-gtv-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = target ? null : await fakeGithub(t);
  const v = given ? null : await startTokenVault(t, vault, { env });
  const backend = given ?? v.backend;
  const store = new RepositoryStore({ dataDir: path.join(root, "data"), home: root });
  t.after(() => store.close());
  const saved = [];
  const lines = [];
  const log = { warn: (line) => lines.push(String(line)), error: () => {} };
  const tokenVault = new GithubTokenVault({
    repositories: store,
    tokens: backend,
    originFor: () => target ?? fake.origin,
    onSaved: (id) => saved.push(id),
    log,
  });
  store.vault = tokenVault;
  const readSecret = (id) => JSON.parse(fs.readFileSync(store.secretFile(id), "utf8"));
  const dataBytes = () => {
    let text = "";
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }))
        if (entry.isDirectory()) walk(path.join(dir, entry.name));
        else text += fs.readFileSync(path.join(dir, entry.name), "utf8");
    };
    walk(path.join(root, "data"));
    return text;
  };
  return { store, backend, vault: tokenVault, fake, saved, lines, readSecret, dataBytes };
}

const sortedRefs = (refs) => Object.values(refs).sort();
const listedRefs = async (backend) => (await backend.list()).map((r) => r.ref).sort();

test("origins per host kind", () => {
  assert.deepEqual(githubOrigins("https://github.com"), [
    "https://github.com",
    "https://api.github.com",
    "https://gist.github.com",
    "https://uploads.github.com",
  ]);
  assert.deepEqual(githubOrigins("https://acme.ghe.com"), [
    "https://acme.ghe.com",
    "https://api.acme.ghe.com",
    "https://uploads.acme.ghe.com",
  ]);
  assert.deepEqual(githubOrigins("https://git.corp.example"), [
    "https://git.corp.example",
    "https://gist.git.corp.example",
  ]);
});

test("the Basic secret carries the token after x-access-token and decodes back", () => {
  const secret = basicSecret("ghp_abc");
  assert.equal(Buffer.from(secret, "base64").toString(), "x-access-token:ghp_abc");
  assert.equal(tokenOfBasic(secret), "ghp_abc");
  assert.equal(tokenOfBasic("not base64 !"), null);
  assert.equal(GITHUB_KIND, "github");
  assert.deepEqual(GITHUB_PLACEMENT, {
    in: "header",
    name: "authorization",
    prefix: "Basic ",
  });
});

test("create stores one record per origin and a marker without a token", async (t) => {
  const { store, backend, vault: v, fake, saved: savedIds, ...f } = await setup(t);
  const saved = await v.create(input);
  const file = f.readSecret(saved.id);
  assert.deepEqual(Object.keys(file), ["vaultRefs"]);
  assert.deepEqual(Object.keys(file.vaultRefs).sort(), githubOrigins(HOST).sort());
  assert.ok(Object.values(file.vaultRefs).every(validRef));
  assert.equal(store.token(saved.id), null); // what an older release reads
  assert.deepEqual(store.secret(saved.id), { vaultRefs: file.vaultRefs });
  const records = await backend.list();
  assert.equal(records.length, 2);
  assert.ok(records.every((r) => r.kind === "github" && r.placement.prefix === "Basic "));
  assert.deepEqual(records.map((r) => r.ref).sort(), sortedRefs(file.vaultRefs));
  assert.equal(saved.tokenType, "classic");
  assert.equal(saved.tokenCheck.state, "valid");
  assert.equal(saved.tokenCheck.tokenType, "classic");
  assert.equal(saved.tokenCheck.login, "octo");
  assert.equal(fake.lastAuthorization, `Basic ${basicSecret("ghp_abc")}`); // through the records
  assert.equal(v.view(saved).tokenStorage, "vault");
  assert.equal(v.view(saved).tokenFileReason, null);
  assert.deepEqual(v.refs(saved.id), file.vaultRefs);
  assert.deepEqual(savedIds, [saved.id]);
  assert.equal(f.dataBytes().includes("ghp_abc"), false);
  assert.equal(f.dataBytes().includes(basicSecret("ghp_abc")), false);
  // The connection's records reach GitHub; the store hands out no token.
  const access = store.credentialAccess(saved.id, HOST);
  assert.equal(access.token, null);
  const response = await access.fetchImpl(`${HOST}/api/v3/user`);
  assert.equal(response.status, 200);
  assert.equal(v.access(saved.id, "https://elsewhere.example"), null);
});

for (const reason of ["tls", "unreachable"])
  test(`a host the vault cannot reach (${reason}) keeps the token a file`, async (t) => {
    const target = reason === "tls" ? await untrustedHttps(t) : await closedOrigin();
    const { store, backend, vault: v, lines } = await setup(t, { target });
    const saved = await v.create(input);
    assert.equal(store.token(saved.id), "ghp_abc");
    assert.deepEqual(await backend.list(), []);
    assert.equal(v.view(saved).tokenStorage, "file");
    assert.equal(v.view(saved).tokenFileReason, `host-${reason}`);
    assert.equal(saved.tokenType, undefined); // read off the token
    assert.equal(saved.tokenCheck, undefined);
    assert.deepEqual(store.credentialAccess(saved.id, HOST).token, "ghp_abc");
    assert.ok(lines.every((line) => !line.includes("ghp_abc")));
    // A new token is checked again and stays a file for the same reason.
    const updated = await v.update(saved.id, { name: "Corp", token: "ghp_new" });
    assert.equal(updated.tokenFileReason, `host-${reason}`);
  });

test("rotation writes new records, switches the marker, then removes the old records", async (t) => {
  const { store, backend, vault: v, fake, saved: savedIds } = await setup(t);
  const saved = await v.create(input);
  const old = v.refs(saved.id);
  const updated = await v.update(saved.id, { name: "Corp", token: "ghp_new" });
  const now = v.refs(saved.id);
  assert.equal(
    sortedRefs(now).some((ref) => sortedRefs(old).includes(ref)),
    false,
  );
  assert.deepEqual(await listedRefs(backend), sortedRefs(now));
  assert.equal(fake.lastAuthorization, `Basic ${basicSecret("ghp_new")}`);
  assert.equal(updated.tokenCheck.state, "valid");
  assert.equal(store.token(saved.id), null);
  assert.deepEqual(savedIds, [saved.id, saved.id]);
  // A change without a token keeps the records.
  const renamed = await v.update(saved.id, { name: "Renamed" });
  assert.equal(renamed.name, "Renamed");
  assert.deepEqual(v.refs(saved.id), now);
  assert.deepEqual(await listedRefs(backend), sortedRefs(now));
  // A new host needs the token again: the records are bound to the old host.
  await assert.rejects(
    v.update(saved.id, { name: "Corp", host: "https://other.example" }),
    {
      status: 400,
    },
  );
  assert.deepEqual(v.refs(saved.id), now);
});

test("a marker write that throws removes the new records and keeps the old token usable", async (t) => {
  const { store, backend, vault: v } = await setup(t);
  const saved = await v.create(input);
  const old = v.refs(saved.id);
  t.mock.method(store, "updateCredential", () => {
    throw new Error("disk full");
  });
  await assert.rejects(
    v.update(saved.id, { name: "Corp", token: "ghp_new" }),
    /disk full/,
  );
  assert.deepEqual(v.refs(saved.id), old);
  assert.deepEqual(await listedRefs(backend), sortedRefs(old));
  const response = await store
    .credentialAccess(saved.id, HOST)
    .fetchImpl(`${HOST}/api/v3/user`);
  assert.equal(response.status, 200);
});

test("remove deletes the records and the file", async (t) => {
  const { store, backend, vault: v } = await setup(t);
  const saved = await v.create(input);
  await v.remove(saved.id);
  assert.deepEqual(await backend.list(), []);
  assert.equal(fs.existsSync(store.secretFile(saved.id)), false);
  assert.deepEqual(store.listCredentials(), []);
  assert.equal(v.refs(saved.id), null);
});

test("with fileReasonFor('github') set the token is written as { token } and the view names the reason", async (t) => {
  const {
    store,
    backend,
    vault: v,
    readSecret,
  } = await setup(t, {
    env: { NODE_EXTRA_CA_CERTS: "/nonexistent/ca.pem" },
  });
  const saved = await v.create(input);
  assert.deepEqual(readSecret(saved.id), { token: "ghp_abc" });
  assert.equal(backend.fileReasonFor("github"), "proxy-or-ca");
  assert.deepEqual(await backend.list(), []);
  assert.equal(v.view(saved).tokenStorage, "file");
  assert.equal(v.view(saved).tokenFileReason, "proxy-or-ca");
  assert.equal(store.credential(saved.id).tokenFileReason, undefined);
});

test("in file mode the vault delegates to the store as before", async (t) => {
  const {
    store,
    vault: v,
    readSecret,
    saved: savedIds,
  } = await setup(t, {
    tokens: createFileTokenBackend(),
  });
  const saved = await v.create(input);
  assert.deepEqual(readSecret(saved.id), { token: "ghp_abc" });
  assert.equal(saved.tokenCheck, undefined);
  assert.deepEqual(v.view(saved), {
    ...saved,
    tokenStorage: "file",
    tokenFileReason: null,
  });
  await v.update(saved.id, { name: "Corp", host: "https://other.example" });
  assert.equal(store.token(saved.id), "ghp_abc");
  assert.equal(
    store.credentialAccess(saved.id, "https://other.example").token,
    "ghp_abc",
  );
  await v.remove(saved.id);
  assert.equal(fs.existsSync(store.secretFile(saved.id)), false);
  assert.deepEqual(savedIds, [saved.id]);
});

test("a check answered while the token was rotated is dropped", async (t) => {
  const { store, vault: v, fake } = await setup(t);
  const saved = await v.create(input);
  const checked = [];
  store.onChecked = (id, result) => checked.push([id, result.state]);
  const held = fake.holdNext();
  const pending = store.checkCredential(saved.id);
  await held.reached;
  const rotated = await v.update(saved.id, { name: "Corp", token: "ghp_new" });
  held.answer();
  assert.equal(await pending, null);
  assert.deepEqual(checked, []);
  assert.deepEqual(store.credential(saved.id).tokenCheck, rotated.tokenCheck);
  // A check of the current records is kept and heard.
  const fresh = await store.checkCredential(saved.id);
  assert.equal(fresh.tokenCheck.state, "valid");
  assert.equal(fresh.tokenCheck.tokenType, "classic");
  assert.deepEqual(checked, [[saved.id, "valid"]]);
});

test("in file mode an update answers the store's first error, as before", async (t) => {
  const { store, vault: v } = await setup(t, { tokens: createFileTokenBackend() });
  const saved = await v.create(input);
  // An invalid name and an invalid token: the store names the name first.
  const bad = { name: "", token: 5 };
  let expected;
  try {
    store.updateCredential(saved.id, bad);
  } catch (error) {
    expected = error;
  }
  assert.ok(expected);
  await assert.rejects(v.update(saved.id, bad), { message: expected.message });
});

test("an input the store refuses costs no vault put and no request to GitHub", async (t) => {
  const { store, backend, vault: v, fake } = await setup(t);
  const saved = await v.create(input);
  const requests = fake.authorizations.length;
  const put = t.mock.method(backend, "put");
  for (const call of [
    () => v.create({ ...input, agentDefault: "yes" }),
    () => v.create({ ...input, name: "" }),
    () => v.create({ ...input, commitIdentity: "nobody" }),
    () => v.update(saved.id, { name: "Corp", token: "ghp_new", agentDefault: "yes" }),
    () => v.update(saved.id, { name: "", token: "ghp_new" }),
    () => v.update(saved.id, { name: "Corp", token: "ghp_new", commitIdentity: "x" }),
  ])
    await assert.rejects(call(), { status: 400 });
  assert.equal(put.mock.callCount(), 0);
  assert.equal(fake.authorizations.length, requests);
  assert.equal(store.listCredentials().length, 1);
});

test("a host change without a new token drops the stored file reason", async (t) => {
  const target = await closedOrigin();
  const { store, vault: v } = await setup(t, { target });
  const saved = await v.create(input);
  assert.equal(store.credential(saved.id).tokenFileReason, "host-unreachable");
  // The same host keeps it.
  await v.update(saved.id, { name: "Renamed" });
  assert.equal(store.credential(saved.id).tokenFileReason, "host-unreachable");
  const moved = await v.update(saved.id, { name: "Corp", host: "https://other.example" });
  assert.equal(store.credential(saved.id).tokenFileReason, undefined);
  assert.equal(v.view(moved).tokenFileReason, null);
  assert.equal(store.token(saved.id), "ghp_abc");
});

// No door of the GitHub broker serves a port other than 443, an IP literal, a single
// label, a trailing dot or localhost.
for (const [label, host] of [
  ["a port", "https://ghe.example:8443"],
  ["an IPv4 address", "https://10.0.0.5"],
  ["an IPv6 address", "https://[fd00::5]"],
  ["a single label", "https://ghe"],
  ["a trailing dot", "https://ghe.example."],
  ["localhost", "https://localhost"],
  ["a .localhost name", "https://git.localhost"],
])
  test(`a host with ${label} keeps the token a file (host-unsupported)`, async (t) => {
    const { store, backend, vault: v, fake, readSecret } = await setup(t);
    const put = t.mock.method(backend, "put");
    const saved = await v.create({ ...input, host });
    assert.deepEqual(readSecret(saved.id), { token: "ghp_abc" });
    assert.equal(put.mock.callCount(), 0);
    assert.deepEqual(fake.authorizations, []);
    assert.equal(saved.tokenFileReason, "host-unsupported");
    assert.equal(store.credential(saved.id).tokenFileReason, "host-unsupported");
    assert.deepEqual(
      [v.view(saved).tokenStorage, v.view(saved).tokenFileReason],
      ["file", "host-unsupported"],
    );
    // A new token stays a file for the same reason.
    const updated = await v.update(saved.id, { name: "Corp", token: "ghp_new" });
    assert.equal(updated.tokenFileReason, "host-unsupported");
    assert.deepEqual(readSecret(saved.id), { token: "ghp_new" });
    assert.equal(put.mock.callCount(), 0);
    assert.deepEqual(await backend.list(), []);
  });

test("the server's clone of a host with a port and an IP address uses the credential helper", async (t) => {
  const { store, vault: v } = await setup(t);
  const dir = path.dirname(store.dataDir);
  const fixture = await gitFixture(t, dir);
  environment(t, { GIT_SSL_CAINFO: fixture.ca });
  const saved = await v.create({
    ...input,
    host: fixture.origin,
    token: "private-fixture-token",
  });
  assert.equal(saved.tokenFileReason, "host-unsupported");
  // The git door is never asked.
  store.broker = {
    port: 1,
    issue: () => assert.fail("the git door was used"),
  };
  const project = await store.clone({
    credentialId: saved.id,
    url: `${fixture.origin}/repo.git`,
    parentDirectory: dir,
    folderName: "cloned",
  });
  assert.equal(
    fs.readFileSync(path.join(project.path, "README.md"), "utf8"),
    "Authentic HTTPS fixture content\n",
  );
  assert.ok(
    fixture.requests.some(
      (request) => request.auth === `Basic ${basicSecret("private-fixture-token")}`,
    ),
  );
});

test("a token the vault refuses keeps the token a file (outside-limits)", async (t) => {
  const { store, backend, vault: v, fake, readSecret } = await setup(t);
  // Its Basic value is longer than the vault takes for a header secret.
  const long = `ghp_${"a".repeat(13000)}`;
  const saved = await v.create({ ...input, token: long });
  assert.deepEqual(readSecret(saved.id), { token: long });
  assert.deepEqual(await backend.list(), []);
  assert.deepEqual(fake.authorizations, []);
  assert.equal(store.credential(saved.id).tokenFileReason, "outside-limits");
  assert.deepEqual(
    [v.view(saved).tokenStorage, v.view(saved).tokenFileReason],
    ["file", "outside-limits"],
  );
});

test("a token too short for the vault's reflected check keeps the token a file (outside-limits)", async (t) => {
  const { store, backend, vault: v, fake, readSecret } = await setup(t);
  const saved = await v.create({ ...input, token: "abc" });
  assert.deepEqual(readSecret(saved.id), { token: "abc" });
  assert.deepEqual(await backend.list(), []);
  assert.deepEqual(fake.authorizations, []);
  assert.equal(store.credential(saved.id).tokenFileReason, "outside-limits");
});

test("records the vault's list does not prove keep the token a file without a reason", async (t) => {
  const { store, backend, vault: v, fake, readSecret } = await setup(t);
  const list = backend.list.bind(backend);
  // The list after the puts lacks one of them.
  const mocked = t.mock.method(backend, "list", async () => (await list()).slice(1));
  const saved = await v.create(input);
  mocked.mock.restore();
  assert.deepEqual(readSecret(saved.id), { token: "ghp_abc" });
  assert.deepEqual(await backend.list(), []);
  assert.deepEqual(fake.authorizations, []);
  assert.equal(store.credential(saved.id).tokenFileReason, undefined);
  assert.deepEqual(
    [v.view(saved).tokenStorage, v.view(saved).tokenFileReason],
    ["file", null],
  );
  // Another binding is not proof either.
  const rebound = t.mock.method(backend, "list", async () =>
    (await list()).map((record) => ({ ...record, origin: "https://other.example" })),
  );
  const again = await v.create({ ...input, name: "Again" });
  rebound.mock.restore();
  assert.equal(store.credential(again.id).tokenFileReason, undefined);
  assert.deepEqual(readSecret(again.id), { token: "ghp_abc" });
  assert.deepEqual(await backend.list(), []);
});

test("a marker whose records the vault does not hold shows as missing", async (t) => {
  const { store, backend, vault: v } = await setup(t);
  const saved = await v.create(input);
  const refs = Object.values(v.refs(saved.id));
  await backend.remove(refs[0]);
  assert.equal(backend.holds(refs[0]), false);
  assert.deepEqual(
    [v.view(saved).tokenStorage, v.view(saved).tokenFileReason],
    ["missing", null],
  );
  // A vault that has not answered yet may still hold them.
  const unknown = new GithubTokenVault({
    repositories: store,
    tokens: { mode: "vault", holds: () => null, fileReasonFor: () => null },
  });
  assert.equal(unknown.view(saved).tokenStorage, "vault");
});

test("in file mode a marker left behind shows as missing", async (t) => {
  const {
    store,
    vault: v,
    readSecret,
  } = await setup(t, {
    tokens: createFileTokenBackend(),
  });
  const saved = await v.create(input);
  const vaultRefs = Object.fromEntries(githubOrigins(HOST).map((o) => [o, randomUUID()]));
  fs.writeFileSync(store.secretFile(saved.id), JSON.stringify({ vaultRefs }));
  assert.deepEqual(readSecret(saved.id), { vaultRefs });
  assert.equal(v.view(saved).tokenStorage, "missing");
});

test("a check listener that throws does not fail the check", async (t) => {
  const { store, vault: v } = await setup(t);
  const saved = await v.create(input);
  store.onChecked = () => {
    throw new Error("listener failed");
  };
  const checked = await store.checkCredential(saved.id);
  assert.equal(checked.tokenCheck.state, "valid");
  assert.equal(store.credential(saved.id).tokenCheck.state, "valid");
});
