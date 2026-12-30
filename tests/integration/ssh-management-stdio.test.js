import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { sshManagementFixture } from "../helpers/ssh-management.js";
import { SshManagement } from "../../server/features/ssh/ssh-management.js";
import {
  issueSshCapability,
  readCapabilityRecord,
} from "../../server/features/ssh/ssh-capability.js";
import { sshManagementSocket } from "../../server/features/ssh/ssh-management-client.js";
import { writePrivate } from "../../server/lib/storage.js";
import { englishServerMessages } from "../../server/lib/i18n/catalog-en.js";

const script = fileURLToPath(
  new URL("../../server/features/ssh/ssh-mcp.js", import.meta.url),
);
function transport(t, dataDir, credential, env) {
  const child = spawn(
    process.execPath,
    [
      script,
      "--data-dir",
      dataDir,
      "--socket",
      sshManagementSocket(dataDir),
      "--capability",
      credential,
    ],
    { stdio: ["pipe", "pipe", "pipe"], ...(env ? { env } : {}) },
  );
  const closed = once(child, "close").catch(() => {});
  const pending = new Map();
  let sequence = 0,
    stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-8192);
  });
  const rejectPending = () => {
    for (const item of pending.values())
      item.reject(new Error("SSH MCP closed before response"));
    pending.clear();
  };
  child.on("error", rejectPending);
  child.on("close", rejectPending);
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      rejectPending();
      return;
    }
    pending.get(response.id)?.resolve(response);
    pending.delete(response.id);
  });
  let cleanup;
  const close = () =>
    (cleanup ||= (async () => {
      child.kill("SIGKILL");
      await closed;
      lines.close();
    })());
  t.after(close);
  const request = (method, params) => {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("SSH MCP request timed out"));
      }, 5000);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  };
  const initialize = async () => {
    const response = await request("initialize", { protocolVersion: "2025-11-25" });
    assert.equal(response.result?.serverInfo.name, "agentpier-ssh");
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
    );
    return (await request("tools/list")).result.tools.map((tool) => tool.name);
  };
  const call = (name, args = {}) => request("tools/call", { name, arguments: args });
  return { initialize, request, call, close, stderr: () => stderr };
}
function value(response) {
  assert.equal(response.error, undefined);
  assert.notEqual(response.result?.isError, true, JSON.stringify(response));
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE KEY/);
  return JSON.parse(response.result.content[0].text);
}

test(
  "real stdio MCP provisions public project metadata through the management service",
  { timeout: 15000 },
  async (t) => {
    const f = await sshManagementFixture(t),
      session = await f.session("stdio");
    const mcp = transport(t, f.dataDir, session.credentialFile);
    try {
      const instructions = async (name) =>
        (await mcp.request("initialize", { clientInfo: { name, version: "1" } })).result
          .instructions;
      // OpenCode has no start hook, so its server says what the others' hook says.
      const plain = await instructions("claude-code");
      const openCode = await instructions("opencode");
      assert.doesNotMatch(plain, /Project SSH tools are available/);
      assert.ok(openCode.startsWith(`${plain} Project SSH tools are available`));
      assert.match(openCode, /hosts with agentpier_ssh_ssh_list_hosts/);
      const names = await mcp.initialize();
      for (const name of [
        "ssh_generate_key",
        "ssh_import_key",
        "ssh_get_public_key",
        "ssh_list_keys",
      ])
        assert.ok(names.includes(name));
      assert.equal(
        // No key download or export; sftp_download moves files, never key material.
        names.some((name) => !name.startsWith("sftp_") && /download|export/.test(name)),
        false,
      );
      // Coding agents read English even when the shared service raises German text.
      const unnamed = await mcp.call("ssh_generate_key", {
        name: " ",
        requestId: "stdio-unnamed",
      });
      assert.equal(unnamed.result.isError, true);
      assert.equal(
        JSON.parse(unnamed.result.content[0].text).error,
        englishServerMessages.common.invalidName,
      );
      const input = { name: "MCP deployment", requestId: "stdio-generate" };
      const key = value(await mcp.call("ssh_generate_key", input));
      assert.match(key.publicKey, /^ssh-ed25519 /);
      assert.equal(key.projectId, session.project.projectId);
      assert.equal(value(await mcp.call("ssh_generate_key", input)).id, key.id);
      const source = path.join(f.home, "stdio-source");
      const bytes = fs.readFileSync(
        path.join(f.dataDir, "ssh", "identities", key.id, "identity"),
      );
      fs.writeFileSync(source, bytes, { mode: 0o600 });
      const imported = value(
        await mcp.call("ssh_import_key", {
          name: "Imported source",
          sourcePath: source,
          requestId: "stdio-import",
        }),
      );
      assert.equal(imported.id, key.id);
      assert.equal(imported.reused, true);
      assert.deepEqual(fs.readFileSync(source), bytes);
      assert.equal(
        value(await mcp.call("ssh_get_public_key", { keyId: key.id })).publicKey,
        key.publicKey,
      );
      assert.equal(value(await mcp.call("ssh_list_keys")).total, 1);
      const denied = await mcp.call("ssh_download_private_key", { keyId: key.id });
      assert.equal(denied.result.isError, true);
      assert.doesNotMatch(JSON.stringify(denied), /PRIVATE KEY|BEGIN OPENSSH/);
      assert.doesNotMatch(mcp.stderr(), /PRIVATE KEY|BEGIN OPENSSH/);
    } finally {
      await mcp.close();
    }
  },
);

// A nono sandbox denies `ps` (a setuid program), so the server cannot read its
// parent's start time; here there is no `ps` to find.
test("stdio MCP answers where it cannot run ps", { timeout: 15000 }, async (t) => {
  const f = await sshManagementFixture(t),
    session = await f.session("no-ps");
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-no-ps-"));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  const mcp = transport(t, f.dataDir, session.credentialFile, { PATH: empty });
  assert.ok((await mcp.initialize()).includes("ssh_list_hosts"));
  assert.equal(value(await mcp.call("ssh_list_keys")).total, 0);
});

test(
  "catalog migration revokes a stdio MCP capability issued before it",
  { timeout: 15000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-live-cutover-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const keyId = randomUUID(),
      hostId = randomUUID();
    writePrivate(path.join(root, "ssh", "keys.json"), [
      {
        id: keyId,
        name: "Legacy key",
        publicKey: "ssh-ed25519 synthetic",
        fingerprint: "synthetic",
      },
    ]);
    writePrivate(path.join(root, "ssh", "accesses.json"), [
      {
        id: hostId,
        keyId,
        name: "Legacy host",
        host: "host.invalid",
        port: 22,
        username: "deploy",
        hostKey: "ssh-ed25519 synthetic",
      },
    ]);
    const capability = issueSshCapability(root, {
      sessionId: "legacy",
      accountId: "account",
      tool: "codex",
    });
    const session = {
      id: "legacy",
      accountId: "account",
      tool: "codex",
      createdAt: "fixture",
      status: "running",
      sshTools: { enabled: true, generation: capability.generation },
    };
    const credential = capability.credentialFile;
    writePrivate(path.join(root, "sessions", "legacy.json"), session);
    writePrivate(path.join(root, "ssh", "grants", "legacy.json"), {
      identity: [session.id, session.accountId, session.tool, session.createdAt],
      accessIds: [hostId],
    });
    let management, mcp;
    try {
      // The MCP server answers only through the management socket, and the service
      // migrates the legacy files before it opens that socket.
      management = new SshManagement({ dataDir: root, home: root });
      await management.ready;
      // The migration drops the server's records, which revokes every capability.
      assert.equal(readCapabilityRecord(root, session.id), null);
      mcp = transport(t, root, credential);
      const refused = await mcp.request("initialize", { protocolVersion: "2025-11-25" });
      assert.ok(refused.error);
      assert.match(refused.error.message, /revoked|unavailable/i);
      assert.equal(refused.result, undefined);
      assert.equal(management.store.get(hostId).projectId, null);
      assert.deepEqual(management.grants.assigned(session), [hostId]);
      assert.equal(fs.existsSync(path.join(root, "ssh", "accesses.json")), false);
    } finally {
      await mcp?.close();
      await management?.close();
    }
  },
);
