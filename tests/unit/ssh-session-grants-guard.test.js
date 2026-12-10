// The guard of part 1: no session launch names the SSH store, the session records,
// the vault's access key folder, the vault enrollment or a vault socket, neither as a
// sandbox grant, nor in its environment or arguments, nor in the files the session
// reads (its agent folder, its SSH tools' folder). The launch is composed the way
// session creation composes it: the SSH tools (SshIntegration) and then the session's
// SSH agent (prepareSessionSshAgent), for every launch shape the code has.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { SshIntegration } from "../../server/features/ssh/ssh-integration.js";
import { prepareSessionSshAgent } from "../../server/features/ssh/ssh-agent-launch.js";
import { capabilityFolder } from "../../server/features/ssh/ssh-capability.js";
import { enrollmentFile } from "../../server/features/ssh/vault-enrollment.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";
import { forwarderSocketFor } from "../../server/features/ssh/vault-token-wire.js";
import { mailSocketFor } from "../../server/features/ssh/vault-mail-wire.js";
import { forbiddenReached, importGraph } from "../helpers/import-graph.js";
import { fixture, host, hostA, hostKey } from "../helpers/ssh-session-agents-fixture.js";

// The real path of `file` through its nearest existing ancestor (macOS: `/private`).
function realForm(file) {
  for (let base = file; ; base = path.dirname(base)) {
    try {
      return path.join(fs.realpathSync(base), path.relative(base, file));
    } catch {
      if (path.dirname(base) === base) return file;
    }
  }
}

const under = (file, folder) => file === folder || file.startsWith(folder + path.sep);
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every place a session must not reach, with its real path. */
function forbiddenPlaces({ dataDir, agentSocket, enrollmentDir }) {
  const places = [
    path.join(dataDir, "ssh"),
    path.join(dataDir, "sessions"),
    path.join(dataDir, "vault-access"),
    path.dirname(enrollmentFile),
    enrollmentDir,
    agentSocket,
    relaySocketFor(agentSocket),
    forwarderSocketFor(agentSocket),
    mailSocketFor(agentSocket),
  ].filter(Boolean);
  return [...new Set(places.flatMap((place) => [place, realForm(place)]))];
}

/**
 * What of `launch` and `files` names a forbidden place: a grant that equals, lies
 * below or covers one; a text (environment value, argument, file content) that names
 * one or a path below it. `<data>/ssh-tools` and `<data>/ssh-agents` are other names.
 */
function violations(places, { grants = [], texts = {} }) {
  const found = [];
  for (const grant of grants)
    for (const place of places)
      if (under(grant.path, place) || under(place, grant.path))
        found.push(`grant ${grant.access} ${grant.path} reaches ${place}`);
  for (const [where, text] of Object.entries(texts))
    for (const place of places)
      if (new RegExp(`${escaped(place)}(?![\\w.-])`).test(text))
        found.push(`${where} names ${place}`);
  return found;
}

// Every regular file and symlink target below `folder`, as `{ "file:<path>": text }`.
function folderTexts(folder) {
  const texts = {};
  if (!fs.existsSync(folder)) return texts;
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) texts[`link:${file}`] = fs.readlinkSync(file);
    else if (entry.isFile()) texts[`file:${file}`] = fs.readFileSync(file, "utf8");
  }
  return texts;
}

function launchTexts(launch) {
  return {
    ...Object.fromEntries(
      Object.entries(launch.env ?? {}).map(([key, value]) => [`env ${key}`, value]),
    ),
    ...Object.fromEntries(
      (launch.args ?? []).map((value, index) => [`arg ${index}`, String(value)]),
    ),
    command: String(launch.command ?? ""),
  };
}

const webspaceId = "0123abcd-0000-4000-8000-00000000aaaa";

/**
 * One launch through the SSH tools and the session agent, with a key host and (vault
 * mode) a password SFTP host behind the relay assigned, and the agent's files written.
 */
async function composedLaunch(t, { mode, tool, sandboxed = false, assign = true }) {
  const f = fixture(t);
  const vaultDir = fs.mkdtempSync("/tmp/apv-");
  const enrollmentDir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-enrollment-"));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "guard-project-"));
  t.after(() => {
    for (const folder of [vaultDir, enrollmentDir, cwd])
      fs.rmSync(folder, { recursive: true, force: true });
  });
  const agentSocket = path.join(vaultDir, "501-x.sock");
  const vault = mode === "vault";
  const webspace = host(webspaceId, "Webspace", {
    type: "sftp",
    auth: "password",
    interactiveShell: false,
    keyId: null,
    publicKey: null,
    remoteRoot: null,
  });
  f.accesses.push(webspace);
  f.store.keyBackend = vault
    ? {
        mode,
        agentSocket,
        enrollment: { socket: agentSocket, file: path.join(enrollmentDir, "e.json") },
      }
    : { mode, agentSocket: null };
  f.store.relayLogins = () =>
    vault ? new Map([[webspace.id, `${webspace.id}.${randomUUID()}`]]) : new Map();
  f.store.passwordBackend = {
    mode,
    relay: vault
      ? { socket: relaySocketFor(agentSocket), hostKey: hostKey.publicLine }
      : null,
  };
  const integration = new SshIntegration({ dataDir: f.dataDir, accesses: f.store });
  const id = randomUUID();
  f.ids.push(id);
  t.after(() => integration.discard(id));
  const account = { id: "account-1", tool };
  const assigned = assign ? [hostA.id, webspace.id] : [];
  const sshLaunch = await integration.prepare({
    id,
    account,
    cwd,
    launch: { command: tool, args: [], env: { PATH: process.env.PATH } },
    sandboxProfile: sandboxed ? "default" : null,
    sshAccessIds: assigned,
  });
  const launch = await prepareSessionSshAgent(f.agents, {
    id,
    account,
    cwd,
    launch: sshLaunch,
  });
  if (launch.sshAgent) {
    const record = {
      id,
      tool,
      accountId: account.id,
      createdAt: new Date().toISOString(),
      status: "running",
      sshTools: launch.sshTools,
      sshAgent: launch.sshAgent,
    };
    f.save(record);
    await f.grants.set(record, assigned);
    await f.agents.sync(record);
  }
  const places = forbiddenPlaces({ dataDir: f.dataDir, agentSocket, enrollmentDir });
  const details = f.agents.launchDetails(id);
  const found = violations(places, {
    grants: launch.sandboxGrants,
    texts: {
      ...launchTexts(launch),
      ...(details ? folderTexts(details.folder) : {}),
      ...folderTexts(capabilityFolder(f.dataDir, id)),
    },
  });
  return { f, id, launch, details, places, found, agentSocket };
}

test("the guard itself flags a store grant, a vault socket and a store path in a file", (t) => {
  const dataDir = path.join(os.tmpdir(), "guard-self");
  const agentSocket = "/tmp/apv-self/501-x.sock";
  const places = forbiddenPlaces({ dataDir, agentSocket, enrollmentDir: "/etc/e" });
  assert.equal(
    violations(places, { grants: [{ access: "allow", path: dataDir }] }).length > 0,
    true,
  );
  for (const grant of [
    { access: "allow", path: path.join(dataDir, "ssh") },
    { access: "read", path: path.join(dataDir, "ssh", "identities") },
    { access: "read", path: path.join(dataDir, "sessions") },
    { access: "read", path: path.join(dataDir, "vault-access", "key") },
    { access: "read", path: "/etc/agentpier-vault" },
    { access: "socket", path: agentSocket },
    { access: "socket", path: "/tmp/apv-self/501-x.relay.sock" },
    { access: "socket", path: "/tmp/apv-self/501-x.http.sock" },
    { access: "socket", path: "/tmp/apv-self/501-x.mail.sock" },
  ])
    assert.equal(violations(places, { grants: [grant] }).length, 1, grant.path);
  for (const text of [
    `IdentityFile ${path.join(dataDir, "ssh", "identities", "k", "identity")}\n`,
    `'${path.join(dataDir, "sessions")}'`,
    `IdentityAgent ${agentSocket}`,
  ])
    assert.equal(violations(places, { texts: { file: text } }).length, 1, text);
  // The session's own folders only share a prefix.
  assert.deepEqual(
    violations(places, {
      grants: [
        { access: "allow", path: path.join(dataDir, "ssh-tools", "s") },
        { access: "read", path: path.join(dataDir, "ssh-agents", "s") },
      ],
      texts: { env: `${path.join(dataDir, "ssh-agents", "s", "bin")}:/usr/bin` },
    }),
    [],
  );
  t.diagnostic("checker verified");
});

test("no SSH-tools launch grants the store, the session records, the key folder or a vault socket", async (t) => {
  const shapes = [
    { mode: "vault", tool: "codex" },
    { mode: "file", tool: "codex" },
    { mode: "vault", tool: "claude", sandboxed: true },
    { mode: "file", tool: "claude", sandboxed: true },
    { mode: "vault", tool: "opencode", sandboxed: true },
    { mode: "file", tool: "opencode" },
    // A sandboxed session that reaches no host gets no SSH tools and no agent.
    { mode: "vault", tool: "codex", sandboxed: true, assign: false },
    { mode: "file", tool: "claude", sandboxed: true, assign: false },
  ];
  for (const shape of shapes)
    await t.test(JSON.stringify(shape), async (t) => {
      const { launch, details, found, agentSocket, f } = await composedLaunch(t, shape);
      const toolsOn = !(shape.sandboxed && shape.assign === false);
      assert.equal(launch.sshTools?.enabled === true, toolsOn);
      assert.equal(
        Boolean(launch.sshAgent),
        toolsOn,
        "the session agent follows the tools",
      );
      if (toolsOn) {
        // The shape is real: the agent's socket and the tools' sockets are granted,
        // and in vault mode the relay host's ProxyCommand is in the config.
        const sockets = launch.sandboxGrants
          .filter((grant) => grant.access === "socket")
          .map((grant) => grant.path);
        assert.ok(sockets.includes(details.socketPath));
        assert.equal(sockets.length, 3, sockets.join(", "));
        const config = fs.readFileSync(details.configPath, "utf8");
        assert.equal(
          /ProxyCommand .*vault-relay-proxy\.js/.test(config),
          shape.mode === "vault",
        );
        assert.ok(fs.existsSync(path.join(details.folder, "helper.json")));
      }
      assert.ok(
        fs.existsSync(path.join(f.dataDir, "ssh")),
        "the store exists server-side",
      );
      assert.ok(agentSocket.startsWith("/tmp/apv-"));
      assert.deepEqual(found, []);
    });
});

test("the same for a shell session's launch", async (t) => {
  for (const mode of ["vault", "file"])
    for (const sandboxed of [false, true])
      await t.test(`${mode}${sandboxed ? ", sandboxed" : ""}`, async (t) => {
        const { launch, details, found } = await composedLaunch(t, {
          mode,
          tool: "shell",
          sandboxed,
        });
        assert.equal(launch.sshTools.enabled, false);
        assert.ok(launch.sshAgent, "a shell session gets its agent");
        assert.ok(
          launch.sandboxGrants.some(
            (grant) => grant.access === "socket" && grant.path === details.socketPath,
          ),
        );
        assert.deepEqual(found, []);
      });
});

test("in-session entry points import no store or vault client", () => {
  // The SSH MCP server and the console helper reach none of the forbidden modules.
  for (const entry of ["server/features/ssh/ssh-mcp.js", "server/ssh.mjs"])
    assert.deepEqual(forbiddenReached(entry), [], entry);
  // The ProxyCommand helper of plain sftp and scp imports node builtins only.
  const proxy = "server/features/ssh/vault-relay-proxy.js";
  assert.deepEqual([...importGraph(proxy)], [proxy]);
  const source = fs.readFileSync(new URL(`../../${proxy}`, import.meta.url), "utf8");
  const specifiers = [
    ...source.matchAll(
      /(?:^|[\n;])\s*(?:import|export)\s+(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/g,
    ),
    ...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
  ].map((match) => match[1]);
  assert.ok(specifiers.length > 0);
  assert.deepEqual(
    specifiers.filter((specifier) => !specifier.startsWith("node:")),
    [],
  );
  assert.deepEqual(forbiddenReached(proxy), []);
});
