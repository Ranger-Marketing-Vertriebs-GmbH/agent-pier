import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { sshManagementFixture } from "../helpers/ssh-management.js";
import { sshManagementSocket } from "../../server/features/ssh/ssh-management-client.js";
import { startSftpServer } from "../helpers/sftp-server.js";
import { partFiles, tree } from "../helpers/sftp-transfer-fixture.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { GUARD_MARK } from "../helpers/session-fs-guard.js";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { createPasswordBackend } from "../../server/features/ssh/password-backend.js";

const script = fileURLToPath(
  new URL("../../server/features/ssh/ssh-mcp.js", import.meta.url),
);

const vault = createVaultDaemonFixture();
after(() => vault.cleanup());

const PASSWORD = "pw-secret";

const guard = fileURLToPath(new URL("../helpers/session-fs-guard.js", import.meta.url));

/**
 * The MCP child runs with `session-fs-guard.js`: no file below the data folder but its
 * own capability folder, and no file or socket of the vault, is within its reach (the
 * data folder's own metadata stays visible, as the launch folder's checks need it).
 * Every tool that works below therefore works without the store, the session records,
 * the enrollment and the vault.
 */
function guardedEnv(f, capabilityFile, vaultFolder) {
  const guarded = {
    deny: [f.dataDir, ...(vaultFolder ? [vaultFolder] : [])],
    allow: [path.dirname(capabilityFile)],
    exact: [f.dataDir],
  };
  return { ...process.env, AGENTPIER_TEST_FS_GUARD: JSON.stringify(guarded) };
}

// The vault daemon (unprivileged) as the application's key and password backend.
async function useVault(t, f) {
  const layout = vault.layout([{ instanceId: "a" }]);
  const daemon = vault.start(layout);
  t.after(async () => {
    if (daemon.child.exitCode === null) daemon.child.kill("SIGTERM");
    await daemon.exited;
  });
  await daemon.ready;
  const { store } = f.management;
  const socket = layout.entries[0].socket;
  const keyBackend = createKeyBackend({
    dataDir: f.dataDir,
    enrollment: { instanceId: "a", socket },
  });
  store.keyBackend = keyBackend;
  store.keyStore.keyBackend = keyBackend;
  store.passwordBackend = createPasswordBackend({
    dataDir: f.dataDir,
    keyBackend,
    passwords: store.passwords,
  });
  return path.dirname(socket);
}

// The real stdio SSH MCP server of a coding session with one SFTP host granted, run
// without read access to the data folder beyond its own capability folder.
async function transport(t, { auth = "password", inVault = false } = {}) {
  const users = { deploy: { password: PASSWORD } };
  const server = await startSftpServer({ users });
  t.after(() => server.close());
  const f = await sshManagementFixture(t);
  const vaultFolder = inVault ? await useVault(t, f) : null;
  const cli = await f.session("mcp");
  const host = await f.management.ui("createHost", {
    name: "Site",
    host: server.host,
    port: server.port,
    username: "deploy",
    hostKey: server.hostKey,
    type: "sftp",
    auth,
    ...(auth === "password" ? { password: PASSWORD } : {}),
  });
  if (auth === "key") users.deploy = { publicKey: host.publicKey };
  await f.management.grants.set(cli.record, [host.id]);
  const child = spawn(
    process.execPath,
    [
      "--import",
      guard,
      script,
      "--data-dir",
      f.dataDir,
      "--socket",
      sshManagementSocket(f.dataDir),
      "--capability",
      cli.credentialFile,
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: guardedEnv(f, cli.credentialFile, vaultFolder),
    },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const closed = once(child, "close");
  t.after(async () => {
    child.kill("SIGKILL");
    await closed;
  });
  const responses = new Map();
  const order = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    const response = JSON.parse(line);
    order.push(response.id);
    responses.get(response.id)?.(response);
  });
  // A child that exits answers every open request with its stderr, not a hang.
  void closed.then(() => {
    for (const answer of responses.values())
      answer({ error: { message: `MCP child exited: ${stderr}` } });
  });
  const write = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  const request = (id, method, params) =>
    new Promise((resolve) => {
      responses.set(id, resolve);
      write({ jsonrpc: "2.0", id, method, params });
    });
  await request(1, "initialize", { protocolVersion: "2025-11-25" });
  write({ jsonrpc: "2.0", method: "notifications/initialized" });
  await request(2, "tools/list");
  // Its whole stderr: the child's stdin ends (the server exits) and the test waits for
  // its close, so a refusal written late is not missed.
  const finalStderr = async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGTERM"), 5000);
    await closed;
    clearTimeout(timer);
    return stderr;
  };
  return { f, server, cli, host, request, write, order, finalStderr };
}

const text = (response) => JSON.parse(response.result.content[0].text);

test("sftp_job and a cancellation are answered while another call waits", async (t) => {
  const mcp = await transport(t);
  fs.writeFileSync(path.join(mcp.cli.record.cwd, "big.bin"), "x".repeat(65536));
  mcp.server.stallNext("WRITE");
  const started = Date.now();
  const upload = mcp.request(10, "tools/call", {
    name: "sftp_upload",
    arguments: { accessId: mcp.host.id, localPath: "big.bin", remotePath: "/big.bin" },
  });
  // Give the upload time to reach its stalled write.
  await new Promise((resolve) => setTimeout(resolve, 500));
  const status = await mcp.request(11, "tools/call", {
    name: "sftp_job",
    arguments: { jobId: "unknown" },
  });
  assert.equal(JSON.parse(status.result.content[0].text).code, "SFTP_JOB_NOT_FOUND");
  mcp.write({
    jsonrpc: "2.0",
    method: "notifications/cancelled",
    params: { requestId: 10, reason: "user" },
  });
  const cancelled = text(await upload);
  assert.equal(cancelled.status, "cancelled");
  assert.ok(Date.now() - started < 9000, "cancelled before the call's wait ended");
  assert.deepEqual(mcp.order.slice(-2), [11, 10]);
  assert.deepEqual(partFiles(mcp.server.root), []);
  const stderr = await mcp.finalStderr();
  assert.equal(stderr.includes(GUARD_MARK), false, stderr);
});

for (const [name, options] of [
  ["a file-mode password host", {}],
  ["a vault password host (through the door)", { inVault: true }],
  ["a key host (file mode)", { auth: "key" }],
  ["a key host (vault mode)", { auth: "key", inVault: true }],
])
  // A child that reaches for the store waits on a refusal: fail instead of hanging.
  test(
    `the MCP child uploads to and lists ${name} without the store`,
    { timeout: 30000 },
    async (t) => {
      const mcp = await transport(t, options);
      const site = path.join(mcp.cli.record.cwd, "site");
      fs.mkdirSync(site);
      fs.writeFileSync(path.join(site, "index.html"), "hello");
      const call = async (id, tool, args) => {
        const response = await mcp.request(id, "tools/call", {
          name: tool,
          arguments: args,
        });
        assert.equal(response.result.isError, undefined, response.result.content[0].text);
        return text(response);
      };
      const accessId = mcp.host.id;
      const uploaded = await call(20, "sftp_upload", {
        accessId,
        localPath: "site",
        remotePath: "/www",
      });
      assert.equal(uploaded.status, "completed");
      assert.deepEqual(tree(path.join(mcp.server.root, "www")), {
        "index.html": "hello",
      });
      const listed = await call(21, "sftp_list", { accessId, remotePath: "/www" });
      assert.deepEqual(
        listed.entries.map((entry) => entry.name),
        ["index.html"],
      );
      fs.rmSync(site, { recursive: true });
      const downloaded = await call(22, "sftp_download", {
        accessId,
        remotePath: "/www",
      });
      assert.equal(downloaded.status, "completed");
      assert.equal(
        fs.readFileSync(path.join(mcp.cli.record.cwd, "www", "index.html"), "utf8"),
        "hello",
      );
      // Unassigned, the server hands out nothing and the tools refuse.
      await mcp.f.management.grants.set(mcp.cli.record, []);
      const refused = await mcp.request(23, "tools/call", {
        name: "sftp_list",
        arguments: { accessId },
      });
      assert.equal(refused.result.isError, true);
      assert.equal(text(refused).status, 403);
      const stderr = await mcp.finalStderr();
      assert.equal(stderr.includes(GUARD_MARK), false, stderr);
    },
  );

test("the guard refuses the data folder's store and the vault's socket", async (t) => {
  const f = await sshManagementFixture(t);
  const cli = await f.session("guarded");
  const vaultFolder = fs.mkdtempSync("/tmp/apv-guard-");
  t.after(() => fs.rmSync(vaultFolder, { recursive: true, force: true }));
  // Other spellings of the data folder: its real path (macOS: `/private/var/...`) and a
  // symlink outside every guarded folder.
  const links = fs.mkdtempSync(path.join(os.tmpdir(), "guard-link-"));
  t.after(() => fs.rmSync(links, { recursive: true, force: true }));
  const link = path.join(links, "data");
  fs.symlinkSync(f.dataDir, link);
  const probe = `
    import fs from "node:fs";
    import net from "node:net";
    const [data, capability, vault, real, link] = process.argv.slice(1);
    const outcome = (run) => { try { run(); return "read"; } catch (error) { return error.code; } };
    const socket = await new Promise((resolve) => {
      try {
        net.connect(vault + "/a.sock").on("error", (error) => resolve(error.code));
      } catch (error) {
        resolve(error.code);
      }
    });
    console.log(JSON.stringify({
      catalog: outcome(() => fs.readdirSync(data + "/ssh")),
      sessions: outcome(() => fs.readFileSync(data + "/sessions/guarded.json")),
      realCatalog: outcome(() => fs.readdirSync(real + "/ssh")),
      linkedCatalog: outcome(() => fs.readdirSync(link + "/ssh")),
      capability: outcome(() => fs.readFileSync(capability)),
      folder: outcome(() => fs.statSync(data)),
      socket,
    }));
  `;
  const child = spawn(
    process.execPath,
    [
      "--import",
      guard,
      "--input-type=module",
      "-e",
      probe,
      f.dataDir,
      cli.credentialFile,
      vaultFolder,
      fs.realpathSync(f.dataDir),
      link,
    ],
    { env: guardedEnv(f, cli.credentialFile, vaultFolder) },
  );
  let out = "",
    err = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (err += chunk));
  await once(child, "close");
  assert.deepEqual(JSON.parse(out), {
    catalog: "EACCES",
    sessions: "EACCES",
    realCatalog: "EACCES",
    linkedCatalog: "EACCES",
    capability: "read",
    folder: "read",
    socket: "EACCES",
  });
  assert.equal(err.split(GUARD_MARK).length - 1, 5, err);
});
