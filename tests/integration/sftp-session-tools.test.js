import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sshManagementFixture } from "../helpers/ssh-management.js";
import { startSftpServer } from "../helpers/sftp-server.js";
import { partFiles, tree } from "../helpers/sftp-transfer-fixture.js";
import { auditEvent } from "../../server/features/audit/audit-schema.js";
import { SshTools } from "../../server/features/ssh/ssh-tools.js";
import {
  sshManagementClient,
  sshManagementSocket,
} from "../../server/features/ssh/ssh-management-client.js";
import { SftpSessionTools } from "../../server/features/sftp/sftp-session-tools.js";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { createPasswordBackend } from "../../server/features/ssh/password-backend.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const vault = createVaultDaemonFixture();
after(() => vault.cleanup());

// The real vault daemon (unprivileged) and a key backend enrolled with it for `dataDir`.
async function enrolledKeyBackend(t, dataDir) {
  const layout = vault.layout([{ instanceId: "a" }]);
  const daemon = vault.start(layout);
  t.after(async () => {
    if (daemon.child.exitCode === null) daemon.child.kill("SIGTERM");
    await daemon.exited;
  });
  await daemon.ready;
  const socket = layout.entries[0].socket;
  return createKeyBackend({ dataDir, enrollment: { instanceId: "a", socket } });
}

const PASSWORD = "pw-secret";

// A coding session with an SFTP host granted, wired like the session MCP process: the
// tools know only the data folder (for its protection), the management socket and the
// capability; the store and the grants are the application's (`f.management`).
// With `vault`, the application keeps keys and passwords in an enrolled vault; with
// `auth: "key"` the host signs in with a managed key.
async function fixture(
  t,
  { remoteRoot, options = {}, vault: inVault = false, auth = "password" } = {},
) {
  const users = { deploy: { password: PASSWORD } };
  const server = await startSftpServer({ users });
  t.after(() => server.close());
  const audit = [];
  const f = await sshManagementFixture(t, {
    audit: { append: (event) => audit.push(auditEvent(event)) },
  });
  const { store, grants } = f.management;
  if (inVault) {
    const keyBackend = await enrolledKeyBackend(t, f.dataDir);
    store.keyBackend = keyBackend;
    store.keyStore.keyBackend = keyBackend;
    store.passwordBackend = createPasswordBackend({
      dataDir: f.dataDir,
      keyBackend,
      passwords: store.passwords,
    });
  }
  const cli = await f.session("cli");
  const host = await f.management.ui("createHost", {
    name: "Site",
    host: server.host,
    port: server.port,
    username: "deploy",
    hostKey: server.hostKey,
    type: "sftp",
    auth,
    ...(auth === "password" ? { password: PASSWORD } : {}),
    ...(remoteRoot ? { remoteRoot } : {}),
  });
  if (auth === "key") users.deploy = { publicKey: host.publicKey };
  await grants.set(cli.record, [host.id]);
  const socket = sshManagementSocket(f.dataDir);
  const side = { dataDir: f.dataDir, socket, capability: cli.capability };
  const tools = new SshTools(side);
  t.after(() => tools.close());
  const { wrapManage = (manage) => manage, ...rest } = options;
  const sftp = new SftpSessionTools({
    ...side,
    manage: wrapManage(sshManagementClient(socket, cli.capability)),
    ...rest,
  });
  t.after(() => sftp.close());
  const project = cli.record.cwd;
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  return { f, server, cli, host, store, grants, tools, sftp, project, write, audit };
}

async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("condition not reached");
}

test("ssh_list_hosts reports type and remoteRoot", async (t) => {
  const fx = await fixture(t, { remoteRoot: "/www" });
  fs.mkdirSync(path.join(fx.server.root, "www"));
  const { hosts } = await fx.tools.call("ssh_list_hosts", {});
  assert.equal(hosts.length, 1);
  assert.equal(hosts[0].accessId, fx.host.id);
  assert.equal(hosts[0].type, "sftp");
  assert.equal(hosts[0].remoteRoot, "/www");
  // A password host with a folder keeps the sftp_* tools and gets no alias.
  assert.deepEqual(hosts[0].use, { via: "sftp_tools" });
  assert.equal(Object.hasOwn(hosts[0], "alias"), false);
  assert.doesNotMatch(JSON.stringify(hosts), new RegExp(PASSWORD));
});

test("there is no ssh_execute, and ssh_test_host on an SFTP host returns SSH_HOST_TYPE", async (t) => {
  const fx = await fixture(t);
  await assert.rejects(
    fx.tools.call("ssh_execute", { accessId: fx.host.id, command: "true" }),
    { message: "Unknown SSH tool." },
  );
  await assert.rejects(fx.cli.call("ssh_test_host", { accessId: fx.host.id }), {
    code: "SSH_HOST_TYPE",
  });
});

test("an SSH host is refused by the sftp tools and the CLI cannot register SFTP hosts", async (t) => {
  const fx = await fixture(t);
  await assert.rejects(
    fx.cli.call("ssh_register_host", {
      name: "Sneaky",
      host: fx.server.host,
      port: fx.server.port,
      username: "deploy",
      hostKey: fx.server.hostKey,
      type: "sftp",
      requestId: "sftp-register",
    }),
    { code: "SSH_INVALID_ARGUMENT" },
  );
  await assert.rejects(
    fx.cli.call("ssh_register_host", {
      name: "Sneaky",
      host: fx.server.host,
      port: fx.server.port,
      username: "deploy",
      hostKey: fx.server.hostKey,
      password: PASSWORD,
      requestId: "sftp-register-password",
    }),
    { code: "SSH_INVALID_ARGUMENT" },
  );
  // An SFTP host's pin is no SSH bootstrap.
  const managed = await fx.cli.call("ssh_generate_key", {
    name: "Session key",
    requestId: "sftp-bootstrap-key",
  });
  await assert.rejects(
    fx.cli.call("ssh_register_host", {
      name: "Bootstrapped",
      host: fx.server.host,
      port: fx.server.port,
      username: "deploy",
      keyId: managed.id,
      hostKey: fx.server.hostKey,
      trustSource: { kind: "existing", accessId: fx.host.id },
      requestId: "sftp-bootstrap",
    }),
    { code: "SSH_HOST_TYPE" },
  );
  // A shell session has no SFTP tools, so it cannot be granted an SFTP host.
  assert.throws(() => fx.grants.set({ ...fx.cli.record, tool: "shell" }, [fx.host.id]), {
    code: "SSH_HOST_TYPE",
  });
  const key = await fx.f.management.ui("createKey", { name: "Deploy key" });
  const ssh = await fx.f.management.ui("createHost", {
    name: "Shell",
    host: "ssh.invalid",
    username: "deploy",
    hostKey: fx.server.hostKey,
    keyId: key.id,
  });
  await fx.grants.set(fx.cli.record, [fx.host.id, ssh.id]);
  await assert.rejects(fx.tools.call("sftp_list", { accessId: ssh.id }), {
    code: "SSH_HOST_TYPE",
  });
  const session = await fx.grants.get(fx.cli.record);
  assert.deepEqual(
    session.commands.map((item) => item.id),
    [ssh.id],
  );
});

test("sftp_list through the vault relay lists the allowed folder", async (t) => {
  const fx = await fixture(t, { remoteRoot: "/www", vault: true });
  fx.write(path.join(fx.server.root, "www", "index.html"), "hi");
  fx.write(path.join(fx.server.root, "secret.txt"), "s");
  // The password is in the vault: the session's process gets a relay login, no password.
  const connection = fx.store.sftpConnection(fx.host.id);
  assert.equal(Object.hasOwn(connection, "password"), false);
  assert.ok(connection.relay.login.startsWith(`${fx.host.id}.`));
  assert.equal(
    fs.existsSync(path.join(fx.f.dataDir, "ssh", "passwords", fx.host.id)),
    false,
  );
  // The session's tools are sent through the server's relay door.
  const answer = await fx.cli.call("sftp_connection", { accessId: fx.host.id });
  assert.equal(answer.auth, "door");
  assert.equal(Object.hasOwn(answer, "password"), false);
  const listed = await fx.tools.call("sftp_list", { accessId: fx.host.id });
  assert.deepEqual(
    listed.entries.map((entry) => entry.name),
    ["index.html"],
  );
  // The allowed folder stays enforced by the tool.
  await assert.rejects(
    fx.tools.call("sftp_list", { accessId: fx.host.id, remotePath: "/" }),
    { code: "SFTP_PATH_REFUSED" },
  );
});

for (const inVault of [false, true])
  test(`a key host signs in through the server's sign (${inVault ? "vault" : "file"} mode)`, async (t) => {
    const fx = await fixture(t, { auth: "key", vault: inVault });
    fx.write(path.join(fx.project, "site", "a.txt"), "key upload");
    const answer = await fx.cli.call("sftp_connection", { accessId: fx.host.id });
    assert.equal(answer.auth, "sign");
    assert.equal(answer.publicKey, fx.host.publicKey);
    const result = await fx.tools.call("sftp_upload", {
      accessId: fx.host.id,
      localPath: "site",
      remotePath: "/www",
    });
    assert.equal(result.status, "completed");
    assert.deepEqual(tree(path.join(fx.server.root, "www")), { "a.txt": "key upload" });
    const listed = await fx.tools.call("sftp_list", { accessId: fx.host.id });
    assert.deepEqual(
      listed.entries.map((entry) => entry.name),
      ["www"],
    );
    // Both sign-ins offered the host's key, signed by the server (the answer carries
    // only the public half).
    const blob = fx.host.publicKey.split(/\s+/)[1];
    assert.ok(fx.server.offeredKeys().filter((key) => key === blob).length >= 2);
    assert.equal(JSON.stringify(answer).includes(fx.host.keyId), false);
  });

test("sftp_upload of a project folder", async (t) => {
  const fx = await fixture(t);
  fx.write(path.join(fx.project, "site", "index.html"), "<h1>hi</h1>");
  fx.write(path.join(fx.project, "site", "css", "a.css"), "body{}");
  fx.write(path.join(fx.project, "site", ".env"), "TOKEN=1");
  const planned = await fx.tools.call("sftp_upload", {
    accessId: fx.host.id,
    localPath: "site",
    remotePath: "/www",
    dryRun: true,
  });
  assert.equal(planned.status, "planned");
  assert.equal(planned.summary.files, 2);
  assert.deepEqual(tree(path.join(fx.server.root)), {});
  const result = await fx.tools.call("sftp_upload", {
    accessId: fx.host.id,
    localPath: "site",
    remotePath: "/www",
  });
  assert.equal(result.status, "completed");
  assert.equal(result.files, 2);
  assert.equal(result.summary.files, 2);
  assert.deepEqual(tree(path.join(fx.server.root, "www")), {
    "index.html": "<h1>hi</h1>",
    "css/a.css": "body{}",
  });
  assert.deepEqual(partFiles(fx.server.root), []);
  const listed = await fx.tools.call("sftp_list", {
    accessId: fx.host.id,
    remotePath: "/www",
  });
  assert.deepEqual(
    listed.entries.map((entry) => entry.name),
    ["css", "index.html"],
  );
  const stat = await fx.tools.call("sftp_stat", {
    accessId: fx.host.id,
    remotePath: "www/index.html",
  });
  assert.equal(stat.type, "file");
  assert.equal(stat.size, 11);
});

test("localPath outside the project refused", async (t) => {
  const fx = await fixture(t);
  for (const localPath of ["../outside", "/etc", path.join(fx.f.dataDir, "ssh")])
    await assert.rejects(
      fx.tools.call("sftp_upload", { accessId: fx.host.id, localPath, remotePath: "/x" }),
      { code: "SFTP_PATH_REFUSED" },
      localPath,
    );
  await assert.rejects(
    fx.tools.call("sftp_upload", {
      accessId: fx.host.id,
      localPath: "a",
      remotePath: "/x",
      bogus: true,
    }),
    { code: "SSH_INVALID_ARGUMENT" },
  );
});

test("sftp_download into the project", async (t) => {
  const fx = await fixture(t);
  fx.write(path.join(fx.server.root, "backup", "db.sql"), "dump");
  fx.write(path.join(fx.server.root, "backup", "logs", "a.log"), "log");
  const result = await fx.tools.call("sftp_download", {
    accessId: fx.host.id,
    remotePath: "/backup",
  });
  assert.equal(result.status, "completed");
  assert.equal(result.files, 2);
  assert.deepEqual(tree(path.join(fx.project, "backup")), {
    "db.sql": "dump",
    "logs/a.log": "log",
  });
  await assert.rejects(
    fx.tools.call("sftp_download", { accessId: fx.host.id, remotePath: "/missing" }),
    { code: "SFTP_NOT_FOUND" },
  );
});

test("sftp_sync dryRun lists deletes without changing anything", async (t) => {
  const fx = await fixture(t);
  fx.write(path.join(fx.project, "site", "keep.txt"), "new");
  fx.write(path.join(fx.server.root, "www", "keep.txt"), "old!");
  fx.write(path.join(fx.server.root, "www", "stale.txt"), "stale");
  const before = tree(fx.server.root);
  const planned = await fx.tools.call("sftp_sync", {
    accessId: fx.host.id,
    direction: "up",
    localPath: "site",
    remotePath: "/www",
    deleteExtra: true,
    dryRun: true,
  });
  assert.equal(planned.status, "planned");
  assert.deepEqual(planned.summary.delete, ["stale.txt"]);
  assert.deepEqual(planned.summary.update, ["keep.txt"]);
  assert.deepEqual(tree(fx.server.root), before);
  const synced = await fx.tools.call("sftp_sync", {
    accessId: fx.host.id,
    direction: "up",
    localPath: "site",
    remotePath: "/www",
    deleteExtra: true,
  });
  assert.equal(synced.status, "completed");
  assert.equal(synced.deleted, 1);
  // Deleting local files needs a named folder, never the whole launch folder.
  await assert.rejects(
    fx.tools.call("sftp_sync", {
      accessId: fx.host.id,
      direction: "down",
      remotePath: "/www",
      deleteExtra: true,
      dryRun: true,
    }),
    { code: "SSH_INVALID_ARGUMENT" },
  );
  const down = await fx.tools.call("sftp_sync", {
    accessId: fx.host.id,
    direction: "down",
    remotePath: "/www",
    localPath: "site",
    deleteExtra: true,
    dryRun: true,
  });
  assert.equal(down.status, "planned");
  assert.deepEqual(tree(path.join(fx.server.root, "www")), { "keep.txt": "new" });
});

test("mkdir, rename and delete run as write jobs confined to the allowed folder", async (t) => {
  const fx = await fixture(t, { remoteRoot: "/www" });
  fx.write(path.join(fx.server.root, "www", "a.txt"), "a");
  fx.write(path.join(fx.server.root, "secret.txt"), "s");
  const made = await fx.tools.call("sftp_mkdir", {
    accessId: fx.host.id,
    remotePath: "deep/er",
    parents: true,
  });
  assert.equal(made.status, "completed");
  assert.ok(fs.statSync(path.join(fx.server.root, "www", "deep", "er")).isDirectory());
  const renamed = await fx.tools.call("sftp_rename", {
    accessId: fx.host.id,
    remotePath: "a.txt",
    toPath: "deep/b.txt",
  });
  assert.equal(renamed.status, "completed");
  assert.equal(
    fs.readFileSync(path.join(fx.server.root, "www", "deep", "b.txt"), "utf8"),
    "a",
  );
  for (const remotePath of ["/secret.txt", "../secret.txt", "/"])
    await assert.rejects(
      fx.tools.call("sftp_delete", { accessId: fx.host.id, remotePath }),
      { code: "SFTP_PATH_REFUSED" },
      remotePath,
    );
  await assert.rejects(
    fx.tools.call("sftp_delete", { accessId: fx.host.id, remotePath: "/www" }),
    { code: "SFTP_PATH_REFUSED" },
  );
  await assert.rejects(
    fx.tools.call("sftp_delete", { accessId: fx.host.id, remotePath: "deep" }),
    { code: "SFTP_TYPE_CONFLICT" },
  );
  const deleted = await fx.tools.call("sftp_delete", {
    accessId: fx.host.id,
    remotePath: "deep",
    recursive: true,
  });
  assert.equal(deleted.status, "completed");
  assert.equal(deleted.files, 1);
  assert.equal(deleted.dirs, 2);
  assert.deepEqual(tree(fx.server.root), { "secret.txt": "s" });
});

// Starts a stalled upload through `fx.sftp`, runs `revoke` and waits for the job's end.
async function revokedJob(fx, revoke) {
  fx.write(path.join(fx.project, "big.bin"), "x".repeat(65536));
  fx.server.stallNext("WRITE");
  const started = await fx.sftp.call("sftp_upload", {
    accessId: fx.host.id,
    localPath: "big.bin",
    remotePath: "/big.bin",
  });
  assert.equal(started.status, "running");
  assert.ok(started.jobId);
  await revoke();
  const ended = await until(async () => {
    try {
      const job = await fx.sftp.call("sftp_job", { jobId: started.jobId });
      return job.status === "running" ? null : job;
    } catch (error) {
      return error;
    }
  });
  assert.equal(ended.code, "SSH_ACCESS_REVOKED");
  assert.equal(fx.sftp.jobs.get("cli", started.jobId).state, "revoked");
  assert.deepEqual(partFiles(fx.server.root), []);
  return started;
}

test("a running job ends revoked when the assignment is removed", async (t) => {
  const fx = await fixture(t, { options: { waitMs: 50, authorizeEveryMs: 20 } });
  await revokedJob(fx, () => fx.grants.set(fx.cli.record, []));
  // The grant is gone when the job reports; the row is still a failed upload.
  const row = await until(() =>
    fx.audit.find((item) => item.details.state === "revoked"),
  );
  assert.equal(row.action, "sftp.failed");
  assert.equal(row.details.code, "SSH_ACCESS_REVOKED");
  assert.equal(row.details.operation, "upload");
});

// What the management client throws when the socket does not answer.
const unreachable = () =>
  Object.assign(new Error("SSH management unavailable."), {
    code: "SSH_UNAVAILABLE",
    status: 503,
  });

// `fail(count)` answers the `count`th authorize request instead of the server.
function failingAuthorize(fail) {
  let count = 0;
  return (manage) => (name, input) => {
    if (name !== "authorize") return manage(name, input);
    const failure = fail((count += 1));
    return failure ? Promise.reject(failure) : manage(name, input);
  };
}

test("a running job ends revoked on an explicit 403 to authorize", async (t) => {
  let failing = false;
  const forbidden = Object.assign(new Error("revoked"), { status: 403 });
  const fx = await fixture(t, {
    options: {
      waitMs: 50,
      authorizeEveryMs: 20,
      wrapManage: failingAuthorize(() => failing && forbidden),
    },
  });
  await revokedJob(fx, () => (failing = true));
});

test("a job whose authorize fails once in transport continues", async (t) => {
  const fx = await fixture(t, {
    options: { wrapManage: failingAuthorize((count) => count === 1 && unreachable()) },
  });
  fx.write(path.join(fx.project, "site", "a.txt"), "a");
  fx.write(path.join(fx.project, "site", "b.txt"), "b");
  const done = await fx.sftp.call("sftp_upload", {
    accessId: fx.host.id,
    localPath: "site",
    remotePath: "/site",
  });
  assert.equal(done.status, "completed");
  assert.deepEqual(tree(path.join(fx.server.root, "site")), {
    "a.txt": "a",
    "b.txt": "b",
  });
});

test("a job ends failed, not revoked, when authorize stays unanswered", async (t) => {
  let failing = false;
  const fx = await fixture(t, {
    options: {
      waitMs: 50,
      authorizeEveryMs: 20,
      wrapManage: failingAuthorize(() => failing && unreachable()),
    },
  });
  fx.write(path.join(fx.project, "big.bin"), "x".repeat(65536));
  fx.server.stallNext("WRITE");
  const started = await fx.sftp.call("sftp_upload", {
    accessId: fx.host.id,
    localPath: "big.bin",
    remotePath: "/big.bin",
  });
  assert.equal(started.status, "running");
  failing = true;
  const ended = await until(async () => {
    try {
      const job = await fx.sftp.call("sftp_job", { jobId: started.jobId });
      return job.status === "running" ? null : job;
    } catch (error) {
      return error;
    }
  });
  assert.equal(ended.code, "SFTP_FAILED");
  assert.equal(fx.sftp.jobs.get("cli", started.jobId).state, "failed");
  const row = await until(() => fx.audit.find((item) => item.action === "sftp.failed"));
  assert.equal(row.details.state, "failed");
  assert.equal(row.details.code, "SSH_UNAVAILABLE");
});

test("sftp_job reports progress and cancels", async (t) => {
  const fx = await fixture(t, { options: { waitMs: 50 } });
  fx.write(path.join(fx.project, "big.bin"), "x".repeat(65536));
  fx.server.stallNext("WRITE");
  const started = await fx.sftp.call("sftp_upload", {
    accessId: fx.host.id,
    localPath: "big.bin",
    remotePath: "/big.bin",
  });
  assert.equal(started.status, "running");
  // The job counts its files once its plan is ready, shortly after it starts.
  let running = await fx.sftp.call("sftp_job", { jobId: started.jobId });
  for (let i = 0; running.progress.files !== 1 && i < 150; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    running = await fx.sftp.call("sftp_job", { jobId: started.jobId });
  }
  assert.equal(running.status, "running");
  assert.equal(running.progress.files, 1);
  assert.equal(running.progress.bytes, 65536);
  await assert.rejects(
    fx.sftp.call("sftp_upload", {
      accessId: fx.host.id,
      localPath: "big.bin",
      remotePath: "/big.bin",
    }),
    // Also the answer of a full key vault relay, which no job of the session explains.
    { code: "SFTP_BUSY", message: /the key vault's SFTP relay is busy/ },
  );
  const cancelled = await fx.sftp.call("sftp_job", {
    jobId: started.jobId,
    cancel: true,
  });
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(partFiles(fx.server.root), []);
  await assert.rejects(fx.sftp.call("sftp_job", { jobId: "unknown" }), {
    code: "SFTP_JOB_NOT_FOUND",
  });
});

test("no tool result contains the password", async (t) => {
  const fx = await fixture(t);
  fx.write(path.join(fx.project, "site", "a.txt"), "a");
  const results = [];
  const record = async (name, input) => {
    try {
      results.push(await fx.tools.call(name, input));
    } catch (error) {
      results.push({ error: String(error), json: JSON.stringify(error), ...error });
    }
  };
  const accessId = fx.host.id;
  await record("ssh_list_hosts", {});
  await record("sftp_list", { accessId });
  await record("sftp_stat", { accessId, remotePath: "/missing" });
  await record("sftp_upload", { accessId, localPath: "site", remotePath: "/www" });
  await record("sftp_download", { accessId, remotePath: "/www", localPath: "back" });
  await record("sftp_sync", { accessId, direction: "down", remotePath: "/www" });
  await record("sftp_mkdir", { accessId, remotePath: "/new" });
  await record("sftp_rename", { accessId, remotePath: "/new", toPath: "/newer" });
  await record("sftp_delete", { accessId, remotePath: "/newer" });
  await record("sftp_execute", { accessId });
  await record("ssh_execute", { accessId, command: "true" });
  assert.equal(results.length, 11);
  assert.doesNotMatch(JSON.stringify(results), new RegExp(PASSWORD));
  assert.doesNotMatch(JSON.stringify(fx.audit), new RegExp(PASSWORD));
});

test("writes are audited by the application with source mcp", async (t) => {
  const fx = await fixture(t);
  fx.write(path.join(fx.project, "site", "a.txt"), "FILE-CONTENT");
  await fx.tools.call("sftp_upload", {
    accessId: fx.host.id,
    localPath: "site",
    remotePath: "/www",
  });
  await fx.tools.call("sftp_list", { accessId: fx.host.id });
  await assert.rejects(
    fx.tools.call("sftp_rename", {
      accessId: fx.host.id,
      remotePath: "/missing",
      toPath: "/other",
    }),
    { code: "SFTP_NOT_FOUND" },
  );
  const rows = await until(() => (fx.audit.length >= 2 ? fx.audit : null));
  assert.deepEqual(
    rows.map((row) => row.action),
    ["sftp.completed", "sftp.failed"],
  );
  const [done, failed] = rows;
  assert.equal(done.source, "mcp");
  assert.equal(done.resourceType, "ssh");
  assert.equal(done.resourceId, fx.host.id);
  assert.equal(done.sessionId, "cli");
  assert.equal(done.details.operation, "upload");
  assert.equal(done.details.files, 1);
  assert.equal(done.details.bytes, 12);
  assert.equal(done.details.remotePath, "/www");
  assert.equal(done.details.localPath, "site");
  assert.equal(failed.details.code, "SFTP_NOT_FOUND");
  assert.equal(failed.outcome, "failure");
  const text = JSON.stringify(rows);
  assert.doesNotMatch(text, new RegExp(PASSWORD));
  assert.doesNotMatch(text, /FILE-CONTENT/);
  assert.equal(done.details.reported, "session");
  assert.equal(failed.details.reported, "session");
  // An unknown id is refused without a row; an existing host never granted is denied.
  const before = fx.audit.length;
  await assert.rejects(
    fx.cli.call("sftp_record", {
      accessId: "00000000-0000-4000-8000-000000000000",
      operation: "upload",
      state: "completed",
    }),
    { code: "SSH_WRONG_PROJECT" },
  );
  assert.equal(fx.audit.length, before);
  const other = await fx.f.management.ui("createHost", {
    name: "Other site",
    host: fx.server.host,
    port: fx.server.port,
    username: "other",
    hostKey: fx.server.hostKey,
    type: "sftp",
    auth: "password",
    password: "other-secret",
  });
  await assert.rejects(
    fx.cli.call("sftp_record", {
      accessId: other.id,
      operation: "upload",
      state: "completed",
    }),
    { code: "SSH_WRONG_PROJECT" },
  );
  assert.equal(fx.audit.length, before + 1);
  assert.equal(fx.audit.at(-1).action, "sftp.denied");
});
