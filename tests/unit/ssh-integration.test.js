import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pidStart } from "../../vendor/agentbus/core/proc.js";
import { SshIntegration } from "../../server/features/ssh/ssh-integration.js";
import {
  SFTP_HINT_ENV,
  SFTP_RELAY_HINT_ENV,
  sshReminder,
} from "../../server/features/ssh/ssh-hook.js";
import {
  authorizeSsh,
  capabilityFolder,
  capabilityRecordFile,
} from "../../server/features/ssh/ssh-capability.js";
import {
  sshManagementSocket,
  sshRelayDoorSocket,
} from "../../server/features/ssh/ssh-management-client.js";
import { writePrivate } from "../../server/lib/storage.js";
import { relayProxyScript } from "../../server/features/ssh/ssh-session-config.js";

for (const tool of ["codex", "claude", "opencode"]) {
  test(`scoped SSH launch for ${tool} rotates and requires live initialization`, async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-integration-"));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const integration = new SshIntegration({ dataDir });
    const input = {
      id: "session-one",
      account: { id: "account", tool },
      cwd: dataDir,
      launch: { command: tool, args: [], env: {} },
    };
    const launch = await integration.prepare(input);
    assert.equal(launch.sshTools.enabled, true);
    assert.equal(launch.sshTools.project.cwd, fs.realpathSync(dataDir));
    const session = {
      id: input.id,
      accountId: "account",
      tool,
      status: "running",
      sshTools: launch.sshTools,
    };
    writePrivate(path.join(dataDir, "sessions", `${session.id}.json`), session);
    const folder = path.join(dataDir, "ssh-tools", session.id);
    assert.equal(capabilityFolder(dataDir, session.id), folder);
    assert.ok(
      launch.sandboxGrants.some(
        (grant) => grant.access === "allow" && grant.path === folder,
      ),
    );
    const credentialFile = path.join(folder, `${launch.sshTools.generation}.json`);
    const capability = JSON.parse(fs.readFileSync(credentialFile, "utf8"));
    assert.equal(authorizeSsh(dataDir, capability).id, session.id);
    assert.throws(() => authorizeSsh(dataDir, { ...capability, sessionId: "other" }));
    assert.equal(integration.status(session).state, "starting");
    const readyFile = path.join(folder, "ready.json");
    writePrivate(readyFile, {
      generation: launch.sshTools.generation,
      pid: process.pid,
      pidStart: pidStart(process.pid),
      parentPid: process.ppid,
      parentStart: pidStart(process.ppid),
    });
    assert.equal(integration.status(session).state, "ready");
    const ready = JSON.parse(fs.readFileSync(readyFile));
    writePrivate(readyFile, { ...ready, pidStart: "reused" });
    assert.equal(integration.status(session).ready, false);
    // A sandbox that denies `ps` leaves the server without start times: accepted
    // only from a sandboxed session, whose live process still has to be the child
    // of the parent it names.
    const unstamped = { ...ready, pidStart: null, parentStart: null };
    writePrivate(readyFile, unstamped);
    assert.equal(integration.status(session).ready, false);
    const sandboxed = { ...session, sandbox: { profile: "default" } };
    assert.equal(integration.status(sandboxed).ready, true);
    writePrivate(readyFile, { ...unstamped, parentPid: process.pid });
    assert.equal(integration.status(sandboxed).ready, false);
    if (tool === "codex")
      assert.match(launch.args.join(" "), /mcp_servers.agentpier_ssh=/);
    if (tool === "claude") assert.ok(launch.args.includes("--plugin-dir"));
    if (tool === "opencode")
      assert.ok(
        JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT).mcp.servers.agentpier_ssh
          .disabled === false,
      );
    const second = await integration.prepare(input);
    assert.notEqual(second.sshTools.generation, launch.sshTools.generation);
    assert.throws(() => authorizeSsh(dataDir, capability));
    integration.discard(session.id);
    assert.equal(integration.status(session).state, "reload-required");
  });
}
test("SSH skips login and headless sessions", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-integration-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const integration = new SshIntegration({ dataDir });
  const launch = { args: [] };
  for (const extra of [{ purpose: "login" }, { pipeline: { headless: true } }])
    assert.equal(await integration.prepare({ launch, ...extra }), launch);
});

test("shell binds project independently without model tools or hints", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-shell-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const launch = { args: [], env: {} };
  const result = await new SshIntegration({ dataDir }).prepare({
    account: { tool: "shell" },
    cwd: dataDir,
    launch,
  });
  assert.equal(result.sshTools.enabled, false);
  assert.equal(result.sshTools.project.cwd, fs.realpathSync(dataDir));
  assert.deepEqual(result.args, []);
  assert.deepEqual(result.env, {});
});

for (const tool of ["shell", "codex", "claude", "opencode"]) {
  test(`${tool} registers project before issuing credentials and propagates registration failures`, async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-registration-"));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const input = {
      id: "registered",
      account: { id: "account", tool },
      cwd: dataDir,
      launch: { args: [], env: {} },
    };
    const file = capabilityRecordFile(dataDir, input.id);
    let seen;
    const integration = new SshIntegration({
      dataDir,
      onProject: async (binding) => {
        assert.equal(fs.existsSync(file), false);
        await Promise.resolve();
        seen = binding;
      },
    });
    const result = await integration.prepare(input);
    assert.deepEqual(seen, result.sshTools.project);
    assert.ok(seen?.projectId);
    integration.discard(input.id);
    const failure = new Error("registration unavailable");
    const failing = new SshIntegration({
      dataDir,
      onProject: async () => {
        throw failure;
      },
    });
    await assert.rejects(failing.prepare(input), (error) => error === failure);
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(input.launch, { args: [], env: {} });
  });
}
test("a sandboxed session that can reach no host gets neither the SSH tools nor their grants", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-integration-sandbox-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const integration = new SshIntegration({ dataDir, accesses: { list: () => [] } });
  const launch = { command: "codex", args: [], env: {} };
  const prepared = await integration.prepare({
    id: "sandboxed-none",
    account: { id: "account", tool: "codex" },
    cwd: dataDir,
    launch,
    sandboxProfile: "codex-default",
    sshAccessIds: [],
  });
  // Its sockets and capability would serve nothing, so a session that can reach no
  // host is not given the tools at all.
  assert.deepEqual(prepared, launch);
  assert.equal(prepared.sshTools, undefined);
  assert.equal(prepared.sandboxGrants, undefined);
  assert.equal(fs.existsSync(path.join(dataDir, "ssh", "capabilities")), false);
});

// What a sandboxed SSH-tools launch is granted, in either key mode: its capability
// folder, node and the MCP's entry, the management socket, the relay door and the
// ProxyCommand helper. Never the store, the session records or the vault.
const toolGrants = (dataDir, id) => [
  { access: "allow", path: capabilityFolder(dataDir, id) },
  { access: "read", path: process.execPath },
  {
    access: "read",
    path: fileURLToPath(new URL("../../server/features/ssh/ssh-mcp.js", import.meta.url)),
  },
  { access: "socket", path: sshManagementSocket(dataDir) },
  { access: "socket", path: sshRelayDoorSocket(dataDir) },
  { access: "read", path: relayProxyScript },
];

test("a sandboxed session with an assigned host is granted no store and no session records", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-integration-sandbox-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const integration = new SshIntegration({ dataDir, accesses: { list: () => [] } });
  const prepared = await integration.prepare({
    id: "sandboxed-assigned",
    account: { id: "account", tool: "codex" },
    cwd: dataDir,
    launch: { command: "codex", args: [], env: {} },
    sandboxProfile: "codex-default",
    sshAccessIds: ["access-one"],
  });
  assert.equal(prepared.sshTools.enabled, true);
  assert.deepEqual(prepared.sandboxGrants, toolGrants(dataDir, "sandboxed-assigned"));
});

for (const mode of ["vault", "file"])
  test(`a sandboxed session in ${mode} mode gets no vault grant`, async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-integration-vault-"));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const enrollment = path.join(dataDir, "etc", "enrolled.json");
    const keyBackend =
      mode === "vault"
        ? {
            mode,
            agentSocket: "/var/run/agentpier-vault/501-abc.sock",
            enrollment: {
              socket: "/var/run/agentpier-vault/501-abc.sock",
              file: enrollment,
            },
          }
        : { mode, agentSocket: null };
    const integration = new SshIntegration({
      dataDir,
      accesses: { list: () => [], keyBackend },
    });
    const prepared = await integration.prepare({
      id: `sandboxed-${mode}`,
      account: { id: "account", tool: "codex" },
      cwd: dataDir,
      launch: { command: "codex", args: [], env: {} },
      sandboxProfile: "codex-default",
      sshAccessIds: ["access-one"],
    });
    // The proxy helper reaches the server's relay door in both modes; the vault's
    // own sockets and its enrollment are never granted.
    assert.deepEqual(prepared.sandboxGrants, toolGrants(dataDir, `sandboxed-${mode}`));
  });

test("a sandboxed session inheriting a project host gets the SSH tools without the store", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-integration-inherited-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  let projectId;
  const integration = new SshIntegration({
    dataDir,
    accesses: { list: () => [{ id: "access-two", projectId }] },
    onProject: (binding) => {
      projectId = binding.projectId;
    },
  });
  // Nothing is assigned to the session: the host belongs to the project the
  // working directory resolves to, which is what `SshSessions.inherited` reads.
  const prepared = await integration.prepare({
    id: "sandboxed-inherited",
    account: { id: "account", tool: "codex" },
    cwd: dataDir,
    launch: { command: "codex", args: [], env: {} },
    sandboxProfile: "codex-default",
    sshAccessIds: [],
  });
  assert.equal(prepared.sshTools.enabled, true);
  assert.deepEqual(prepared.sandboxGrants, toolGrants(dataDir, "sandboxed-inherited"));
});

test("an unsandboxed session keeps the SSH tools without an assignment", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-integration-open-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const integration = new SshIntegration({ dataDir });
  const prepared = await integration.prepare({
    id: "unsandboxed-none",
    account: { id: "account", tool: "codex" },
    cwd: dataDir,
    launch: { command: "codex", args: [], env: {} },
    sshAccessIds: [],
  });
  // Assigning a host to a running unsandboxed session still works, so its MCP
  // server is registered up front as before.
  assert.equal(prepared.sshTools.enabled, true);
});

test("the discovery hint names the sftp tools only when an SFTP host is reachable", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-integration-sftp-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const hosts = [
    { id: "shell", type: "ssh", projectId: null },
    { id: "files", type: "sftp", projectId: null },
  ];
  const integration = new SshIntegration({ dataDir, accesses: { list: () => hosts } });
  const prepare = (id, sshAccessIds) =>
    integration.prepare({
      id,
      account: { id: "account", tool: "codex" },
      cwd: dataDir,
      launch: { command: "codex", args: [], env: { [SFTP_HINT_ENV]: "1" } },
      sshAccessIds,
    });
  assert.equal((await prepare("with-sftp", ["files"])).env[SFTP_HINT_ENV], "1");
  assert.equal((await prepare("ssh-only", ["shell"])).env[SFTP_HINT_ENV], undefined);
  assert.match(
    sshReminder("agentpier_ssh_", { sftp: true }),
    /agentpier_ssh_sftp_upload/,
  );
  assert.match(sshReminder("", { sftp: true }), /sftp_job/);
  assert.doesNotMatch(sshReminder("", { sftp: false }), /sftp_/);
});

test("the scp -s hint goes only to sessions that reach an SFTP host through the relay", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-integration-scp-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const hosts = [
    { id: "keyed", type: "sftp", projectId: null },
    { id: "vaulted", type: "sftp", projectId: null },
  ];
  const integration = new SshIntegration({
    dataDir,
    accesses: { list: () => hosts, relayLogins: () => new Map([["vaulted", "x.y"]]) },
  });
  const prepare = (id, sshAccessIds) =>
    integration.prepare({
      id,
      account: { id: "account", tool: "codex" },
      cwd: dataDir,
      launch: { command: "codex", args: [], env: { [SFTP_RELAY_HINT_ENV]: "1" } },
      sshAccessIds,
    });
  assert.equal((await prepare("relay", ["vaulted"])).env[SFTP_RELAY_HINT_ENV], "1");
  assert.equal((await prepare("file", ["keyed"])).env[SFTP_RELAY_HINT_ENV], undefined);
  assert.match(sshReminder("", { sftp: true, relay: true }), /scp -s/);
  assert.doesNotMatch(sshReminder("", { sftp: true, relay: false }), /scp -s/);
});
