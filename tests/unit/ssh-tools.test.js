import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SshIntegration } from "../../server/features/ssh/ssh-integration.js";
import { SshSessions } from "../../server/features/ssh/ssh-sessions.js";
import { SshTools, sshTools } from "../../server/features/ssh/ssh-tools.js";
import { capabilityFolder } from "../../server/features/ssh/ssh-capability.js";
import { writePrivate } from "../../server/lib/storage.js";
async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-tools-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const integration = new SshIntegration({ dataDir });
  const launch = await integration.prepare({
    cwd: dataDir,
    id: "one",
    account: { id: "account", tool: "codex" },
    launch: {},
  });
  const session = {
    id: "one",
    accountId: "account",
    tool: "codex",
    status: "running",
    createdAt: "today",
    sshTools: launch.sshTools,
  };
  writePrivate(path.join(dataDir, "sessions", "one.json"), session);
  const capability = JSON.parse(
    fs.readFileSync(
      path.join(capabilityFolder(dataDir, "one"), `${launch.sshTools.generation}.json`),
    ),
  );
  // A local synthetic executable replaces SSH, so tests never reach a remote host.
  const store = {
    list: () => [
      { id: "host", name: "Synthetic", host: "example.invalid", privateKey: "SECRET" },
      { id: "other", host: "other.invalid" },
    ],
    get: (id) => ({ id }),
    connection: () => ({ command: process.execPath, args: ["-e"], cwd: dataDir }),
  };
  const grants = new SshSessions({ dataDir, store });
  await grants.set(session, ["host"]);
  return {
    tools: new SshTools({ dataDir, capability, grants, store }),
    grants,
    session,
    dataDir,
  };
}
test("coding sessions have no remote-command tool", async (t) => {
  const names = sshTools.map((tool) => tool.name);
  assert.equal(names.includes("ssh_execute"), false);
  for (const tool of sshTools) assert.doesNotMatch(tool.description, /ssh_execute/);
  const { tools } = await fixture(t);
  await assert.rejects(
    tools.call("ssh_execute", { accessId: "host", command: "true" }),
    /Unknown SSH tool/,
  );
});

test("ssh-tools lists sftp tools with closed schemas", () => {
  const names = sshTools.map((tool) => tool.name);
  for (const name of [
    "sftp_list",
    "sftp_stat",
    "sftp_download",
    "sftp_upload",
    "sftp_sync",
    "sftp_mkdir",
    "sftp_rename",
    "sftp_delete",
    "sftp_job",
  ])
    assert.ok(names.includes(name), name);
  assert.equal(names.includes("sftp_record"), false);
  for (const tool of sshTools.filter(({ name }) => name.startsWith("sftp_"))) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    if (tool.name !== "sftp_job")
      assert.ok(tool.inputSchema.required.includes("accessId"), tool.name);
  }
  const sync = sshTools.find(({ name }) => name === "sftp_sync").inputSchema;
  assert.deepEqual(sync.properties.direction.enum, ["up", "down"]);
  assert.equal(sync.properties.exclude.maxItems, 50);
  assert.equal(sync.properties.exclude.items.maxLength, 200);
  assert.equal(sync.properties.remotePath.maxLength, 4096);
});

test("sftp tools refuse an SSH host before connecting", async (t) => {
  const { tools } = await fixture(t);
  await assert.rejects(tools.call("sftp_list", { accessId: "host" }), {
    code: "SSH_HOST_TYPE",
  });
});

test("ssh_list_hosts says that SSH hosts carry their alias", () => {
  const tool = sshTools.find(({ name }) => name === "ssh_list_hosts");
  assert.match(tool.description, /alias/);
});

test("ssh_list_hosts asks the server instead of reading the store", async (t) => {
  const { tools } = await fixture(t);
  tools.store.list = () => assert.fail("the session reads no store for its hosts");
  const calls = [];
  tools.manage = async (name, args) => {
    calls.push([name, args]);
    return { hosts: [] };
  };
  assert.deepEqual(await tools.call("ssh_list_hosts", {}), { hosts: [] });
  assert.deepEqual(calls, [["list_hosts", {}]]);
  await assert.rejects(tools.call("ssh_list_hosts", { accessId: "host" }), {
    message: "Invalid SSH arguments.",
  });
  assert.equal(calls.length, 1);
});
