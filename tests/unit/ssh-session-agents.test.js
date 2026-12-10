import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readIdentityFile } from "../../server/features/ssh/key-backend-file.js";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import { agentSocketLocation } from "../../server/features/ssh/ssh-agent-socket.js";
import { SSH_AGENT_HINT_ENV } from "../../server/features/ssh/ssh-hook.js";
import {
  agentEligible,
  SessionSshAgents,
  SSH_AGENT_SOCK_ENV,
  SSH_CONFIG_ENV,
} from "../../server/features/ssh/ssh-session-agents.js";
import { sessionFolder } from "../../server/features/ssh/ssh-session-config.js";
import { capabilityFolder } from "../../server/features/ssh/ssh-capability.js";
import { sshRelayDoorSocket } from "../../server/features/ssh/ssh-management-client.js";
import { AgentClient, generateKey, userauth } from "../helpers/ssh-agent-client.js";
import {
  base,
  fixture,
  home,
  host,
  hostA,
  hostB,
  hostKey,
  identitiesAt,
  input,
  keyId,
  launch,
  project,
  root,
  userKey,
} from "../helpers/ssh-session-agents-fixture.js";

test("prepare equips each coding CLI with an agent and the data Task 6 needs", async (t) => {
  const f = fixture(t);
  for (const tool of ["claude", "codex", "opencode"]) {
    const { id, prepared } = await launch(f, { tool });
    const { generation, token, enabled } = prepared.sshAgent;
    assert.deepEqual(Object.keys(prepared.sshAgent).sort(), [
      "binaries",
      "enabled",
      "generation",
      "token",
    ]);
    assert.equal(enabled, true);
    assert.match(generation, /^[0-9a-f-]{36}$/);
    assert.match(token, /^[0-9a-f]{32}$/);
    // No launch wiring here: env, args and grants are untouched.
    assert.deepEqual(
      { ...prepared, sshAgent: undefined },
      {
        ...base(),
        sshAgent: undefined,
      },
    );
    const folder = sessionFolder(f.dataDir, id);
    const socketPath = agentSocketLocation(f.dataDir, id, token, { home }).socketPath;
    const details = f.agents.launchDetails(id);
    // Exactly: own folder, own socket, each resolved binary. Never allow, never a parent.
    assert.deepEqual(details.grants, [
      { access: "read", path: folder },
      { access: "socket", path: socketPath },
      ...Object.values(details.binaries).map((file) => ({ access: "read", path: file })),
    ]);
    assert.deepEqual(prepared.sshAgent.binaries, details.binaries);
    assert.equal(details.socketPath, socketPath);
    assert.equal(details.configPath, path.join(folder, "ssh_config"));
    assert.equal(details.binDir, path.join(folder, "bin"));
    assert.ok(path.isAbsolute(details.binaries.ssh));
    assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
    assert.equal(fs.lstatSync(socketPath).isSocket(), true);
    assert.equal(fs.statSync(path.join(folder, "bin", "ssh")).mode & 0o777, 0o700);
    assert.equal(fs.existsSync(details.configPath), true);
  }
  assert.equal(SSH_CONFIG_ENV, "AGENTPIER_SSH_CONFIG");
  assert.equal(SSH_AGENT_SOCK_ENV, "AGENTPIER_SSH_AUTH_SOCK");
  assert.equal(SSH_AGENT_HINT_ENV, "AGENTPIER_SSH_AGENT");
  assert.equal(f.agents.launchDetails("unknown"), null);
});

test("one eligibility rule covers launches and records", () => {
  const cases = [
    [{ tool: "claude", sshTools: { enabled: true } }, true],
    [{ tool: "codex", sshTools: { enabled: true } }, true],
    [{ tool: "opencode", sshTools: { enabled: true } }, true],
    [{ tool: "claude", sshTools: { enabled: false } }, false],
    [{ tool: "claude" }, false],
    [{ tool: "shell" }, true],
    [{ tool: "shell", sshTools: { enabled: false, project } }, true],
    [{ tool: "shell", purpose: "login" }, false],
    [{ tool: "claude", purpose: "login", sshTools: { enabled: true } }, false],
    [
      { tool: "claude", pipeline: { headless: true }, sshTools: { enabled: true } },
      false,
    ],
    [{ tool: "claude", pipeline: { runId: "r" }, sshTools: { enabled: true } }, true],
    [{ tool: "shell", pipeline: { headless: false } }, true],
    [{ tool: "shell", pipeline: { headless: true } }, false],
    [{ tool: "openclaw", sshTools: { enabled: true } }, false],
    [{}, false],
    [undefined, false],
  ];
  for (const [value, expected] of cases)
    assert.equal(agentEligible(value), expected, JSON.stringify(value));
});

test("login, pipeline, tool-less, agent and old-OpenSSH launches are unchanged", async (t) => {
  const f = fixture(t);
  for (const variant of [
    { purpose: "login" },
    { pipeline: { headless: true } },
    { sshTools: { enabled: false } },
    { tool: "openclaw" },
    { tool: "shell", purpose: "login" },
  ]) {
    const request = input(variant);
    assert.deepEqual(await f.agents.prepare(request), request.launch);
    assert.equal(fs.existsSync(sessionFolder(f.dataDir, request.id)), false);
  }
  const old = new SessionSshAgents({ ...f.deps, openssh: { major: 8, minor: 4 } });
  const none = new SessionSshAgents({ ...f.deps, openssh: null });
  f.started.push(old, none);
  for (const [agents, reason] of [
    [old, "openssh-too-old"],
    [none, "no-openssh"],
  ]) {
    const request = input();
    assert.deepEqual(await agents.prepare(request), request.launch);
    assert.deepEqual(agents.status({ ...request, status: "running", tool: "claude" }), {
      state: "unavailable",
      reason,
      aliases: {},
    });
  }
  // Without an ssh binary on PATH there is nothing to wrap.
  const request = input({ env: { PATH: path.join(root, "empty") } });
  assert.deepEqual(await f.agents.prepare(request), request.launch);
  assert.deepEqual(
    f.agents.status({ id: request.id, status: "running", tool: "claude" }),
    {
      state: "unavailable",
      reason: "no-openssh",
      aliases: {},
    },
  );
  assert.equal(f.agents.status({ id: "x", status: "running" }).reason, "not-eligible");
});

test("an interactive pipeline session gets the agent", async (t) => {
  const f = fixture(t);
  const { prepared } = await launch(f, { pipeline: { runId: "run-1" } });
  assert.equal(prepared.sshAgent.enabled, true);
});

test("shell sessions get the agent without the SSH tools", async (t) => {
  const f = fixture(t);
  const { prepared, record } = await launch(f, {
    tool: "shell",
    sshTools: { enabled: false, project },
  });
  assert.equal(prepared.sshAgent.enabled, true);
  assert.equal(f.agents.status(record).state, "ready");
});

test("sync writes aliases for granted hosts and drops a revoked one", async (t) => {
  const f = fixture(t);
  const { id, record } = await launch(f);
  const configPath = f.agents.launchDetails(id).configPath;
  await f.grants.set(record, [hostA.id, hostB.id]);
  assert.equal(await f.agents.sync(record), "written");
  assert.equal(await f.agents.sync(record), "unchanged");
  const { aliases } = f.agents.status(record);
  assert.deepEqual(Object.keys(aliases).sort(), [hostA.id, hostB.id].sort());
  assert.equal(aliases[hostB.id], "database");
  assert.match(fs.readFileSync(configPath, "utf8"), /^Host database$/m);
  await f.grants.set(record, [hostA.id]);
  assert.equal(await f.agents.sync(record), "written");
  assert.doesNotMatch(fs.readFileSync(configPath, "utf8"), /database/);
  assert.deepEqual(Object.keys(f.agents.status(record).aliases), [hostA.id]);
  // A stopped session or an unknown one is left alone.
  assert.equal(await f.agents.sync({ ...record, status: "stopped" }), "unchanged");
  assert.equal(await f.agents.sync({ ...record, id: "other" }), "unchanged");
  assert.deepEqual(f.logs, []);
});

test("a key-only SFTP host without a folder gets an alias, password and folder hosts do not", async (t) => {
  const f = fixture(t);
  const sftp = { type: "sftp", interactiveShell: false };
  const files = host("sftp-key", "Files", { ...sftp, auth: "key", remoteRoot: null });
  const password = host("sftp-pw", "Password", { ...sftp, auth: "password" });
  const rooted = host("sftp-root", "Rooted", {
    ...sftp,
    auth: "key",
    remoteRoot: "/www",
  });
  f.accesses.push(files, password, rooted);
  const { id, record } = await launch(f);
  await f.grants.set(record, [files.id, password.id, rooted.id]);
  assert.equal(await f.agents.sync(record), "written");
  assert.deepEqual(f.agents.status(record).aliases, { [files.id]: "files" });
  const config = fs.readFileSync(f.agents.launchDetails(id).configPath, "utf8");
  assert.match(config, /^Host files$/m);
  assert.doesNotMatch(config, /password|rooted/);
  // A shell session neither lists nor inherits SFTP hosts: no alias there.
  const shell = await launch(f, { tool: "shell", sshTools: { enabled: false, project } });
  await f.grants.set(shell.record, [files.id]);
  await f.agents.sync(shell.record);
  assert.deepEqual(f.agents.status(shell.record).aliases, {});
});

test("hosts that cannot be rendered are logged by id only", async (t) => {
  const f = fixture(t);
  f.accesses.push(host("access-nouser", "No user", { username: "" }));
  const { record } = await launch(f);
  await f.grants.set(record, [hostA.id, "access-nouser"]);
  await f.agents.sync(record);
  assert.deepEqual(f.logs, [
    ["warn", "Session SSH agent skipped hosts:", "access-nouser"],
  ]);
  const text = JSON.stringify(f.logs);
  assert.equal(text.includes(userKey.publicLine.split(" ")[1]), false);
});

test("authorization follows the record's status, generation and the live grants", async (t) => {
  const f = fixture(t);
  const request = input();
  f.ids.push(request.id);
  const prepared = await f.agents.prepare(request);
  const socketPath = f.agents.launchDetails(request.id).socketPath;
  // No record yet: the agent serves nothing.
  assert.deepEqual(await identitiesAt(socketPath), []);
  const record = {
    id: request.id,
    tool: "claude",
    status: "running",
    sshTools: prepared.sshTools,
    sshAgent: prepared.sshAgent,
  };
  f.save(record);
  await f.grants.set(record, [hostA.id]);
  assert.equal((await identitiesAt(socketPath)).length, 1);
  f.save({ ...record, sshAgent: { ...record.sshAgent, generation: randomUUID() } });
  assert.deepEqual(await identitiesAt(socketPath), []);
  f.save({ ...record, status: "stopped" });
  assert.deepEqual(await identitiesAt(socketPath), []);
  f.save({ ...record, purpose: "login" });
  assert.deepEqual(await identitiesAt(socketPath), []);
  f.save(record);
  await f.grants.set(record, []);
  assert.deepEqual(await identitiesAt(socketPath), []);
});

test("a signature is audited as ssh.connected, a refusal as ssh.denied", async (t) => {
  const f = fixture(t);
  const { id, record } = await launch(f);
  await f.grants.set(record, [hostA.id]);
  const client = await AgentClient.connect(f.agents.launchDetails(id).socketPath);
  t.after(() => client.close());
  const sid = randomBytes(32);
  const data = userauth({ sessionId: sid, keyBlob: userKey.blob });
  assert.equal(await client.signRaw(userKey.blob, data), 5);
  assert.equal(await client.bind({ hostKey, sessionId: sid }), 6);
  assert.ok((await client.sign(userKey.blob, data)).length > 0);
  assert.deepEqual(
    f.audit.map((row) => [row.action, row.sessionId, row.projectId, row.details]),
    [
      ["ssh.denied", id, "project-1", { code: "SSH_AGENT_UNBOUND" }],
      [
        "ssh.connected",
        id,
        "project-1",
        { accessId: hostA.id, hostName: hostA.name, count: 1 },
      ],
    ],
  );
});

test("the session agent signs for an interactive-shell host only bound to its host key", async (t) => {
  const f = fixture(t);
  const device = host("access-console", "Switch", { interactiveShell: true });
  f.accesses.push(device);
  const { id, record } = await launch(f);
  await f.grants.set(record, [device.id]);
  const socketPath = f.agents.launchDetails(id).socketPath;
  const attempt = async (bindKey) => {
    const client = await AgentClient.connect(socketPath);
    t.after(() => client.close());
    const sid = randomBytes(32);
    if (bindKey) assert.equal(await client.bind({ hostKey: bindKey, sessionId: sid }), 6);
    return client.signRaw(
      userKey.blob,
      userauth({ sessionId: sid, keyBlob: userKey.blob }),
    );
  };
  // Without a bind, and bound to another server's key, nothing is signed.
  assert.equal(await attempt(null), 5);
  assert.equal(await attempt(generateKey(root, `other-${randomUUID()}`)), 5);
  // Bound to the pinned host key the helper's ssh gets its signature.
  assert.equal(await attempt(hostKey), 14);
  assert.deepEqual(
    f.audit.map((row) => [row.action, row.details.code ?? row.details.accessId]),
    [
      ["ssh.denied", "SSH_AGENT_UNBOUND"],
      ["ssh.denied", "SSH_AGENT_NOT_GRANTED"],
      ["ssh.connected", device.id],
    ],
  );
});

test("identities are read only by a valid key id and never through a link", async (t) => {
  const f = fixture(t);
  const identity = (id) => readIdentityFile(f.dataDir, id);
  assert.equal(identity(keyId), userKey.privateText);
  for (const bad of ["../x", "", "../../etc/passwd", `${keyId}/..`, null])
    assert.throws(() => identity(bad), { code: "SSH_AGENT_KEY_UNSUPPORTED" });
  const other = "99999999-1111-2222-3333-444444444444";
  const folder = path.join(f.dataDir, "ssh", "identities", other);
  fs.mkdirSync(folder, { mode: 0o700 });
  fs.symlinkSync(path.join(root, "user"), path.join(folder, "identity"));
  assert.throws(() => identity(other));
});

test("a reload keeps the socket path and changes the generation", async (t) => {
  const f = fixture(t);
  const { id, prepared, record } = await launch(f);
  await f.grants.set(record, [hostA.id]);
  const socketPath = f.agents.launchDetails(id).socketPath;
  const again = await f.agents.prepare({
    id,
    account: { id: "account-1", tool: "claude" },
    launch: base(),
  });
  assert.equal(again.sshAgent.token, prepared.sshAgent.token);
  assert.notEqual(again.sshAgent.generation, prepared.sshAgent.generation);
  assert.equal(f.agents.launchDetails(id).socketPath, socketPath);
  // Until the record carries the new generation, nothing is served.
  assert.deepEqual(await identitiesAt(socketPath), []);
  f.save({ ...record, sshAgent: again.sshAgent });
  assert.equal((await identitiesAt(socketPath)).length, 1);
});

// A socket file nobody listens on: a child process bound it and was killed.
async function staleSocket(file) {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `require("net").createServer().listen(${JSON.stringify(file)}, () => console.log("up"))`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise((resolve) => child.stdout.once("data", resolve));
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
  assert.equal(fs.lstatSync(file).isSocket(), true);
}

test("restore listens again at the same path after a restart, replacing a stale socket", async (t) => {
  const f = fixture(t);
  const { id, record } = await launch(f);
  const stopped = await launch(f);
  f.save({ ...stopped.record, status: "stopped" });
  await f.grants.set(record, [hostA.id]);
  await f.agents.sync(record);
  const socketPath = f.agents.launchDetails(id).socketPath;
  const aliases = f.agents.status(record).aliases;
  await f.agents.close();
  assert.equal(fs.existsSync(socketPath), false);
  await staleSocket(socketPath);
  const again = new SessionSshAgents(f.deps);
  f.started.push(again);
  await again.restore();
  assert.equal(again.launchDetails(id).socketPath, socketPath);
  assert.equal((await identitiesAt(socketPath)).length, 1);
  assert.deepEqual(again.status(record).aliases, aliases);
  // Only running sessions come back.
  assert.equal(again.launchDetails(stopped.id), null);
  // A record with a malformed agent is skipped.
  const bad = {
    ...record,
    id: randomUUID(),
    sshAgent: { enabled: true, generation: "../x" },
  };
  f.save(bad);
  const third = new SessionSshAgents(f.deps);
  f.started.push(third);
  await again.close();
  await third.restore();
  assert.equal(third.launchDetails(bad.id), null);
  assert.equal((await identitiesAt(socketPath)).length, 1);
});

test("discard removes the session folder and the socket folder only", async (t) => {
  const f = fixture(t);
  const { id } = await launch(f);
  const other = await launch(f);
  const socketPath = f.agents.launchDetails(id).socketPath;
  await f.agents.discard(id);
  assert.equal(fs.existsSync(sessionFolder(f.dataDir, id)), false);
  assert.equal(fs.existsSync(path.dirname(socketPath)), false);
  assert.equal(f.agents.launchDetails(id), null);
  assert.equal(fs.existsSync(sessionFolder(f.dataDir, other.id)), true);
  assert.equal(fs.existsSync(f.agents.launchDetails(other.id).socketPath), true);
  // An invalid id touches nothing.
  await f.agents.discard("../x");
  await f.agents.discard("");
  assert.equal(fs.existsSync(path.join(f.dataDir, "ssh-agents")), true);
});

test("discard after a restart finds the socket folder through the record", async (t) => {
  const f = fixture(t);
  const { id } = await launch(f);
  const socketPath = f.agents.launchDetails(id).socketPath;
  await f.agents.close();
  await new SessionSshAgents(f.deps).discard(id);
  assert.equal(fs.existsSync(path.dirname(socketPath)), false);
  assert.equal(fs.existsSync(sessionFolder(f.dataDir, id)), false);
});

test("discard never follows a planted link", async (t) => {
  const f = fixture(t);
  const victim = path.join(root, `victim-${randomUUID()}`);
  fs.mkdirSync(path.join(victim, "nested"), { recursive: true });
  fs.writeFileSync(path.join(victim, "nested", "keep"), "keep");
  // A link inside the session folder is unlinked, not followed.
  const { id } = await launch(f);
  fs.symlinkSync(victim, path.join(sessionFolder(f.dataDir, id), "escape"));
  await f.agents.discard(id);
  assert.equal(fs.existsSync(sessionFolder(f.dataDir, id)), false);
  // The session folder itself as a link: only the link goes.
  const linked = randomUUID();
  fs.symlinkSync(victim, sessionFolder(f.dataDir, linked));
  await f.agents.discard(linked);
  assert.equal(fs.existsSync(sessionFolder(f.dataDir, linked)), false);
  // The parent as a link: nothing below it is touched.
  const agentsRoot = path.join(f.dataDir, "ssh-agents");
  fs.rmSync(agentsRoot, { recursive: true });
  fs.symlinkSync(victim, agentsRoot);
  await f.agents.discard("nested");
  assert.deepEqual(fs.readdirSync(path.join(victim, "nested")), ["keep"]);
  fs.unlinkSync(agentsRoot);
});

test("refresh coalesces concurrent calls into one pass", async (t) => {
  const f = fixture(t);
  const first = await launch(f);
  const second = await launch(f);
  await launch(f, { purpose: "login" });
  await f.grants.set(first.record, [hostA.id]);
  const synced = [];
  const sync = f.agents.sync.bind(f.agents);
  f.agents.sync = (session) => {
    synced.push(session.id);
    return sync(session);
  };
  await Promise.all([f.agents.refresh(), f.agents.refresh(), f.agents.refresh()]);
  assert.deepEqual(synced.sort(), [first.id, second.id].sort());
  assert.deepEqual(Object.keys(f.agents.status(first.record).aliases), [hostA.id]);
});

test("close stops listening and keeps the folders", async (t) => {
  const f = fixture(t);
  const { id } = await launch(f);
  const socketPath = f.agents.launchDetails(id).socketPath;
  await f.agents.close();
  assert.equal(fs.existsSync(socketPath), false);
  assert.equal(fs.existsSync(path.dirname(socketPath)), true);
  assert.equal(fs.existsSync(sessionFolder(f.dataDir, id)), true);
});

const relayInfo = {
  socket: "/tmp/apv-fake/run/501-a.relay.sock",
  hostKey: hostKey.publicLine,
};

test("coding sessions get relay hosts, shell sessions do not", async (t) => {
  const f = fixture(t);
  const sftp = { type: "sftp", interactiveShell: false, keyId: null, publicKey: null };
  const webspace = host("0123abcd-0000-4000-8000-00000000aaaa", "Webspace", {
    ...sftp,
    auth: "password",
    remoteRoot: null,
  });
  const rooted = host("0123abcd-0000-4000-8000-00000000bbbb", "Rooted", {
    ...sftp,
    auth: "password",
    remoteRoot: "/www",
  });
  const filed = host("0123abcd-0000-4000-8000-00000000cccc", "Filed", {
    ...sftp,
    auth: "password",
    remoteRoot: null,
  });
  f.accesses.push(webspace, rooted, filed);
  const revision = randomUUID();
  // relayLogins names only passwords in the vault; the rooted row is a defence check.
  f.store.relayLogins = () =>
    new Map([
      [webspace.id, `${webspace.id}.${revision}`],
      [rooted.id, `${rooted.id}.${revision}`],
    ]);
  f.store.passwordBackend = { mode: "vault", relay: relayInfo };
  // Without the SSH tools' generation the session has no capability file for the door.
  const bare = await launch(f);
  await f.grants.set(bare.record, [webspace.id]);
  await f.agents.sync(bare.record);
  assert.deepEqual(f.agents.status(bare.record).aliases, {});
  const generation = randomUUID();
  const { id, record } = await launch(f, {
    sshTools: { enabled: true, project, generation },
  });
  await f.grants.set(record, [hostA.id, webspace.id, rooted.id, filed.id]);
  assert.equal(await f.agents.sync(record), "written");
  assert.deepEqual(f.agents.status(record).aliases, {
    [hostA.id]: "proxmox-2",
    [webspace.id]: "webspace",
  });
  const configPath = f.agents.launchDetails(id).configPath;
  const config = fs.readFileSync(configPath, "utf8");
  assert.match(config, new RegExp(`^ {2}User ${webspace.id}\\.${revision}$`, "m"));
  // The ProxyCommand goes to the server's door with the session's capability file.
  const capabilityFile = path.join(capabilityFolder(f.dataDir, id), `${generation}.json`);
  assert.match(
    config,
    new RegExp(
      `^ {2}ProxyCommand .* '${sshRelayDoorSocket(f.dataDir)}' '${capabilityFile}' '${webspace.id}'$`,
      "m",
    ),
  );
  assert.doesNotMatch(config, /501-a\.relay\.sock/);
  assert.doesNotMatch(config, /rooted|filed/);
  // The relay host never becomes a signing host.
  const { hosts } = await f.agents.authorize(f.agents.agent(id));
  assert.deepEqual(
    hosts.map((item) => item.accessId),
    [hostA.id],
  );
  // Without a relay (a protocol-1 vault, file mode) the block goes.
  f.store.passwordBackend = { mode: "vault", relay: null };
  assert.equal(await f.agents.sync(record), "written");
  assert.deepEqual(Object.keys(f.agents.status(record).aliases), [hostA.id]);
  f.store.passwordBackend = { mode: "vault", relay: relayInfo };
  // A shell session neither lists nor inherits SFTP hosts.
  const shell = await launch(f, { tool: "shell", sshTools: { enabled: false, project } });
  await f.grants.set(shell.record, [webspace.id]);
  await f.agents.sync(shell.record);
  assert.deepEqual(f.agents.status(shell.record).aliases, {});
});

// A vault password backend in memory: records per access, and every removal with the
// session config's User line at that moment.
function memoryVault(configPath) {
  const records = new Map();
  const removals = [];
  return {
    removals,
    records,
    mode: "vault",
    relay: relayInfo,
    onReachability: null,
    async probe() {
      return { version: 2, relay: this.relay, passwords: 0 };
    },
    async put({ accessId, revision }) {
      if (!records.has(accessId)) records.set(accessId, new Set());
      records.get(accessId).add(revision);
      return "vault";
    },
    async has(accessId, revision) {
      return records.get(accessId)?.has(revision) ?? false;
    },
    async remove(accessId, { keepRevision } = {}) {
      const text = fs.existsSync(configPath())
        ? fs.readFileSync(configPath(), "utf8")
        : "";
      removals.push({ keepRevision, user: /^ {2}User (\S+)$/m.exec(text)?.[1] ?? null });
      for (const revision of [...(records.get(accessId) ?? [])])
        if (revision !== keepRevision) records.get(accessId).delete(revision);
    },
    location: () => "vault",
    settle() {},
  };
}

test("a password change rewrites the relay login of a running session", async (t) => {
  const storeDir = fs.mkdtempSync(path.join(root, "store-"));
  const catalog = new SshCatalog({ dataDir: storeDir });
  catalog.migrate();
  let configPath = () => "";
  const passwordBackend = memoryVault(() => configPath());
  const store = new SshAccessStore({
    dataDir: storeDir,
    catalog,
    keyBackend: createKeyBackend({ dataDir: storeDir, enrollment: null }),
    passwordBackend,
  });
  const f = fixture(t, { store });
  // The service wiring (services.js): publishes and password drains refresh the sessions.
  f.agents.follow(catalog);
  const access = await store.create({
    name: "Webspace",
    host: "sftp.example.test",
    port: 22,
    username: "deploy",
    hostKey: hostKey.publicLine,
    type: "sftp",
    auth: "password",
    password: "first",
  });
  const first = catalog.read().sftpHosts[0].credentialRevision;
  const { id, record } = await launch(f, {
    sshTools: { enabled: true, project, generation: randomUUID() },
  });
  configPath = () => f.agents.launchDetails(id).configPath;
  await f.grants.set(record, [access.id]);
  await f.agents.sync(record);
  const userLine = () =>
    /^ {2}User (\S+)$/m.exec(fs.readFileSync(configPath(), "utf8"))?.[1];
  assert.equal(userLine(), `${access.id}.${first}`);
  await store.update(access.id, { password: "second" });
  const second = catalog.read().sftpHosts[0].credentialRevision;
  assert.notEqual(second, first);
  await f.agents.syncs.idle();
  assert.equal(userLine(), `${access.id}.${second}`);
  // The old record went only after the session already named the new one.
  assert.deepEqual(passwordBackend.removals, [
    { keepRevision: second, user: `${access.id}.${second}` },
  ]);
  assert.deepEqual([...passwordBackend.records.get(access.id)], [second]);
});

// A store with a fake vault backend whose answers each case switches.
async function relayStore(t) {
  const storeDir = fs.mkdtempSync(path.join(root, "logins-"));
  const catalog = new SshCatalog({ dataDir: storeDir });
  catalog.migrate();
  const files = new Set();
  const passwordBackend = {
    mode: "vault",
    relay: relayInfo,
    onReachability: null,
    async probe() {
      return { version: 2, relay: this.relay, passwords: 0 };
    },
    async put() {
      return "vault";
    },
    async has() {
      return true;
    },
    async remove() {},
    location: (accessId) => (files.has(accessId) ? "file" : "vault"),
    settle() {},
  };
  const store = new SshAccessStore({
    dataDir: storeDir,
    catalog,
    keyBackend: createKeyBackend({ dataDir: storeDir, enrollment: null }),
    passwordBackend,
  });
  t.after(() => fs.rmSync(storeDir, { recursive: true, force: true }));
  const create = (extra = {}) =>
    store.create({
      name: "Webspace",
      host: "sftp.example.test",
      port: 22,
      username: "deploy",
      hostKey: hostKey.publicLine,
      type: "sftp",
      auth: "password",
      password: "pw",
      ...extra,
    });
  const revision = (id) =>
    catalog.read().sftpHosts.find((row) => row.id === id).credentialRevision;
  return { store, catalog, passwordBackend, files, create, revision };
}

test("relayLogins names only passwords in the vault behind a relay", async (t) => {
  const { store, catalog, passwordBackend, files, create, revision } =
    await relayStore(t);
  const access = await create();
  const login = `${access.id}.${revision(access.id)}`;
  assert.deepEqual([...store.relayLogins()], [[access.id, login]]);
  const empty = (why) => assert.deepEqual([...store.relayLogins()], [], why);
  // File mode.
  passwordBackend.mode = "file";
  empty("file mode");
  passwordBackend.mode = "vault";
  // No relay (protocol-1 vault, or a relay socket path that is too long).
  passwordBackend.relay = null;
  empty("no relay");
  passwordBackend.relay = relayInfo;
  // The password is still in a file.
  files.add(access.id);
  empty("password in a file");
  files.delete(access.id);
  // Found neither as a file nor in the vault.
  store.missingPasswords.set(access.id, revision(access.id));
  empty("password missing");
  store.missingPasswords.delete(access.id);
  // An allowed remote folder.
  await store.update(access.id, { remoteRoot: "/www" });
  empty("remote folder");
  await store.update(access.id, { remoteRoot: null });
  // No revision.
  const current = revision(access.id);
  const setRevision = (value) =>
    catalog.run(() =>
      catalog.replacePart(
        "sftpHosts",
        catalog
          .read()
          .sftpHosts.map((row) =>
            row.id === access.id ? { ...row, credentialRevision: value } : row,
          ),
      ),
    );
  await setRevision(null);
  empty("no revision");
  await setRevision(current);
  // Back to the qualifying row.
  assert.deepEqual([...store.relayLogins()], [[access.id, login]]);
});

test("a relay the vault probe sees change refreshes the sessions", async (t) => {
  const { store, catalog } = await relayStore(t);
  const f = fixture(t, { store });
  let refreshes = 0;
  f.agents.refresh = async () => {
    refreshes += 1;
  };
  f.agents.follow(catalog);
  assert.equal(typeof store.passwordBackend.onRelayChange, "function");
  store.passwordBackend.onRelayChange(relayInfo);
  assert.equal(refreshes, 1);
});

test(
  "a hook that throws, rejects or hangs never keeps old passwords from going",
  { timeout: 10_000 },
  async (t) => {
    for (const [name, hook] of [
      [
        "throws",
        () => {
          throw new Error("sync");
        },
      ],
      ["rejects", async () => Promise.reject(new Error("async"))],
      ["hangs", () => new Promise(() => {})],
    ]) {
      const { store, create, revision } = await relayStore(t);
      const logs = [];
      store.log = { warn: (line) => logs.push(line) };
      store.beforePasswordDrainMs = 50;
      const removed = [];
      store.passwordBackend.remove = async (accessId, options) =>
        removed.push(options.keepRevision);
      const access = await create();
      store.beforePasswordDrain = hook;
      await store.update(access.id, { password: "next" });
      assert.deepEqual(removed, [revision(access.id)], name);
      assert.equal(logs.length, name === "hangs" ? 1 : 0, name);
      if (name === "hangs") assert.match(logs[0], /not refreshed in time/);
    }
  },
);
