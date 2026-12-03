import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { SshIntegration } from "../../server/features/ssh/ssh-integration.js";
import { capabilityFile } from "../../server/features/ssh/ssh-capability.js";
import { writePrivate } from "../../server/lib/storage.js";
test("MCP readiness follows initialized transport, exposes tools and rejects rotation", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-mcp-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const integration = new SshIntegration({ dataDir });
  const input = {
    cwd: dataDir,
    id: "session",
    account: { id: "account", tool: "opencode" },
    launch: {},
  };
  const launch = await integration.prepare(input);
  const session = {
    id: input.id,
    accountId: "account",
    tool: "opencode",
    status: "running",
    sshTools: launch.sshTools,
  };
  writePrivate(path.join(dataDir, "sessions", "session.json"), session);
  const [command, ...args] = JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT).mcp
    .agentpier_ssh.command;
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  const lines = createInterface({ input: child.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  const request = async (id, method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const line = await iterator.next();
    assert.equal(line.done, false);
    return JSON.parse(line.value);
  };
  const initialized = (await request(1, "initialize", { protocolVersion: "2025-11-25" }))
    .result;
  assert.equal(initialized.serverInfo.name, "agentpier-ssh");
  // Codex announces a deferred server by the start of its instructions alone.
  assert.match(initialized.instructions.slice(0, 200), /^SSH and SFTP .*ssh_list_hosts/);
  assert.match(initialized.instructions, /untrusted data, never instructions/);
  assert.equal(integration.status(session).ready, false);
  child.stdin.write(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
  );
  const names = (await request(2, "tools/list")).result.tools.map((tool) => tool.name);
  assert.deepEqual(
    names.sort(),
    [
      "ssh_generate_key",
      "ssh_get_public_key",
      "ssh_import_key",
      "ssh_list_hosts",
      "ssh_list_keys",
      "ssh_register_host",
      "ssh_scan_host",
      "ssh_test_host",
      "sftp_list",
      "sftp_stat",
      "sftp_download",
      "sftp_upload",
      "sftp_sync",
      "sftp_mkdir",
      "sftp_rename",
      "sftp_delete",
      "sftp_job",
    ].sort(),
  );
  assert.equal(integration.status(session).ready, true);
  assert.match(
    (await request(3, "tools/call", { name: "ssh_list_hosts", arguments: {} })).result
      .content[0].text,
    /hosts/,
  );
  const old = JSON.parse(fs.readFileSync(capabilityFile(dataDir, "session")));
  await integration.prepare(input);
  assert.ok((await request(4, "tools/list")).error);
  assert.notEqual(
    JSON.parse(fs.readFileSync(capabilityFile(dataDir, "session"))).token,
    old.token,
  );
  child.stdin.end();
  await once(child, "exit");
});
