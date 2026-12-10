import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { SshTools, sshTools } from "../../server/features/ssh/ssh-tools.js";

// The session side knows the management socket (nothing listens here) and its
// capability; every answer comes from the server, which the tests below stand in for.
async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-tools-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const capability = {
    sessionId: "one",
    generation: randomUUID(),
    token: randomBytes(32).toString("hex"),
  };
  const socket = path.join(dataDir, "absent.sock");
  return { tools: new SshTools({ dataDir, socket, capability }), dataDir, capability };
}

test("the SSH tools need the management socket", async (t) => {
  const { dataDir, capability } = await fixture(t);
  assert.throws(() => new SshTools({ dataDir, capability }), /management socket/);
});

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

test("sftp tools ask the server for the connection and pass its refusal on", async (t) => {
  const { tools, dataDir } = await fixture(t);
  const calls = [];
  tools.sftp.manage = async (name, args) => {
    calls.push([name, args]);
    if (name === "session")
      return { sessionId: "one", generation: "g", projectId: "p", launchPath: dataDir };
    throw Object.assign(new Error("This host is set up for SSH, not SFTP."), {
      code: "SSH_HOST_TYPE",
      status: 409,
    });
  };
  await assert.rejects(tools.call("sftp_list", { accessId: "host" }), {
    code: "SSH_HOST_TYPE",
  });
  assert.deepEqual(calls, [
    ["session", {}],
    ["sftp_connection", { accessId: "host" }],
  ]);
});

test("ssh_list_hosts says that SSH hosts carry their alias", () => {
  const tool = sshTools.find(({ name }) => name === "ssh_list_hosts");
  assert.match(tool.description, /alias/);
});

test("ssh_list_hosts asks the server instead of reading the store", async (t) => {
  const { tools } = await fixture(t);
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
