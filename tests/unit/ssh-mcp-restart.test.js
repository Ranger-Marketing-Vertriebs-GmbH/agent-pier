import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { SshIntegration } from "../../server/features/ssh/ssh-integration.js";
import { SshManagement } from "../../server/features/ssh/ssh-management.js";
import { writePrivate, privateDirectory } from "../../server/lib/storage.js";
const hostId = "11111111-1111-1111-1111-111111111111";
const keyId = "22222222-2222-2222-2222-222222222222";
for (const signal of ["SIGTERM", "SIGKILL"]) {
  test(`same-generation MCP recovers after ${signal}`, { timeout: 15000 }, async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-restart-"));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    writePrivate(path.join(dataDir, "ssh", "keys.json"), [
      {
        id: keyId,
        name: "Synthetic",
        publicKey: "ssh-ed25519 synthetic",
        fingerprint: "synthetic",
      },
    ]);
    writePrivate(path.join(dataDir, "ssh", "accesses.json"), [
      {
        id: hostId,
        keyId,
        name: "Synthetic",
        host: "example.invalid",
        port: 22,
        username: "test",
      },
    ]);
    privateDirectory(path.join(dataDir, "ssh", "keys", hostId));
    // The MCP server asks the management socket, which migrates the legacy files first.
    const management = new SshManagement({ dataDir, home: dataDir });
    await management.ready;
    t.after(() => management.close());
    const integration = new SshIntegration({ dataDir });
    const launch = await integration.prepare({
      cwd: dataDir,
      id: "session",
      account: { id: "account", tool: "opencode" },
      launch: {},
    });
    const session = {
      id: "session",
      accountId: "account",
      tool: "opencode",
      status: "running",
      createdAt: "today",
      sshTools: launch.sshTools,
    };
    writePrivate(path.join(dataDir, "sessions", "session.json"), session);
    writePrivate(path.join(dataDir, "ssh", "grants", "session.json"), {
      identity: [session.id, session.accountId, session.tool, session.createdAt],
      accessIds: [hostId],
    });
    const [command, ...args] = JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT).mcp.servers
      .agentpier_ssh.command;
    async function connect() {
      const child = spawn(command, args, {
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      t.after(() => child.kill("SIGKILL"));
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const send = (id, method, params) =>
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      const next = async () => JSON.parse((await lines.next()).value);
      send(1, "initialize");
      await next();
      send(undefined, "notifications/initialized");
      send(2, "tools/list");
      await next();
      return { child, send, next };
    }
    const first = await connect();
    first.send(3, "tools/call", { name: "ssh_list_hosts", arguments: {} });
    await first.next();
    const exited = once(first.child, "exit");
    first.child.kill(signal);
    await exited;
    const second = await connect();
    second.send(3, "tools/call", { name: "ssh_list_hosts", arguments: {} });
    const result = (await second.next()).result;
    assert.equal(result.isError, undefined, JSON.stringify(result));
    const [host] = JSON.parse(result.content[0].text).hosts;
    assert.equal(host.accessId, hostId);
    const stopped = once(second.child, "exit");
    second.child.stdin.end();
    await stopped;
  });
}
