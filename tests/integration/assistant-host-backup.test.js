import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { Backup } from "../../server/features/operations/backup.js";
import { Restore } from "../../server/features/operations/restore.js";
import { removeAbandonedWork } from "../../server/features/operations/work-claims.js";
import { loadArchive, encodeArchiveV2 } from "../helpers/backup-archive.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import {
  captureAssistants,
  isAssistantMember,
} from "../../server/features/operations/assistant-backup.js";
import {
  readAssistantFeature,
  writeAssistantFeature,
} from "../../server/features/assistants/assistant-feature.js";
import { needsAssistantMaintenance } from "../../server/features/assistants/assistant-maintenance.js";
import { selectedAssistantRuntime } from "../../server/features/assistants/runtimes/openclaw/runtime-install.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { destroyBackupKeys } from "../../server/features/assistants/backup-credentials.js";

const botToken = "fixture-bot-token-123456";
const providerKey = "fixture-provider-key-abcdef";
const oauth = "fixture-oauth-refresh-987";
// The owner's copy of a vault model key for Perplexity web search.
const searchCopy = "sk-or-search-copy-fixture";
const passphrase = "assistant backup fixture phrase";

function fixture(t) {
  const temporary = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "assistant-host-backup-")),
  );
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const dataDir = path.join(temporary, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  return { temporary, dataDir, root: path.join(dataDir, "assistants") };
}
function write(root, relative, content) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, content, { mode: 0o600 });
}
function assistantData(root) {
  const store = new AssistantStore({ dataDir: path.dirname(root) });
  store.db
    .prepare("INSERT INTO assistants VALUES (?,?,?)")
    .run("home", 1, JSON.stringify({ id: "home", name: "Home" }));
  store.close();
  const channels = new DatabaseSync(path.join(root, "channels.sqlite"));
  channels.exec(
    "CREATE TABLE channels(id TEXT PRIMARY KEY, name TEXT); CREATE TABLE channel_credentials(id TEXT PRIMARY KEY, token TEXT)",
  );
  channels.prepare("INSERT INTO channels VALUES (?,?)").run("telegram", "Family chat");
  channels
    .prepare("INSERT INTO channel_credentials VALUES (?,?)")
    .run("telegram", botToken);
  channels.close();
  const search = new DatabaseSync(path.join(root, "web-search.sqlite"));
  search.exec(
    "CREATE TABLE perplexity_copy(id INTEGER PRIMARY KEY CHECK(id=1), connection_id TEXT NOT NULL, key TEXT NOT NULL)",
  );
  search.prepare("INSERT INTO perplexity_copy VALUES (1,?,?)").run("or1", searchCopy);
  search.close();
  write(root, "settings.json", JSON.stringify({ enabled: true }));
  write(
    root,
    "state/openclaw.json",
    JSON.stringify({
      gateway: { port: 1 },
      agents: { defaults: { workspace: path.join(root, "workspaces") } },
      models: { providers: { x: { apiKey: providerKey } } },
    }),
  );
  write(root, "state/credentials/oauth.json", JSON.stringify({ refresh: oauth }));
  write(root, "update.json", JSON.stringify({ phase: "complete" }));
  for (const name of ["runtime.json", "candidate.json"])
    write(
      root,
      name,
      JSON.stringify({
        nodePath: path.join(root, "runtimes/openclaw/bin/node"),
        entryPath: path.join(root, "runtimes/openclaw/openclaw.mjs"),
      }),
    );
  write(root, "workspaces/home/notes.md", "remember the milk");
  write(root, "workspaces/home/cache/recipe.md", "the user's own cache folder");
  write(root, "logs/gateway.log", "started");
  for (const excluded of [
    "runtimes/openclaw/bin/node",
    "npm-cache/_cacache/index",
    "tmp/snapshot-1/database",
    "backups/8b0c5f0e-8f43-4a8e-9a55-3c2f4c1d0e01/payload/state/openclaw.json",
    "tls/gateway-key.pem",
    "backup-keys/8b0c5f0e-8f43-4a8e-9a55-3c2f4c1d0e01.key",
    "owner.json",
    "reminder-webhook.json",
    "state.update-captures/doctor-1/payload/2",
    // Semantic memory search: the downloaded server and model.
    "embeddings/models/model.gguf",
    "embeddings/llama.cpp/b1-linux-x64/llama-server",
  ])
    write(root, excluded, "excluded");
}
const members = (file) => loadArchive(file).files;
function plaintext(file) {
  return members(file)
    .map((member) => Buffer.from(member.content, "base64").toString("latin1"))
    .join("\n");
}
function rows(file, sql) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

test("host backups include assistant data without runtimes, caches or keys", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  const backup = await new Backup({ dataDir }).create();
  const paths = members(backup.file).map((member) => member.path);
  for (const expected of [
    "assistants/assistants.sqlite",
    "assistants/channels.sqlite",
    "assistants/settings.json",
    "assistants/state/openclaw.json",
  ])
    assert.ok(paths.includes(expected), expected);
  // Workspaces are private content: only sealed, in backups with a passphrase.
  assert.equal(
    paths.some((name) => name.startsWith("assistants/workspaces/")),
    false,
  );
  for (const excluded of [
    "logs",
    "runtimes",
    "embeddings",
    "npm-cache",
    "tmp",
    "backups",
    "tls",
    "backup-keys",
    "owner.json",
    "reminder-webhook.json",
    "state.update-captures",
  ])
    assert.equal(
      paths.some(
        (name) =>
          name === `assistants/${excluded}` || name.startsWith(`assistants/${excluded}/`),
      ),
      false,
      excluded,
    );
  // Without credentials nothing secret is kept, not even in sealed form.
  const bytes = plaintext(backup.file);
  for (const secret of [botToken, providerKey, oauth, searchCopy])
    assert.equal(bytes.includes(secret), false);
  assert.equal(
    paths.some((name) => name.endsWith(".agentpier-sealed")),
    false,
  );
  assert.deepEqual(fs.readdirSync(path.join(root, "backup-keys")), [
    "8b0c5f0e-8f43-4a8e-9a55-3c2f4c1d0e01.key",
  ]);
  assert.ok(new Backup({ dataDir }).plan({}).components.includes("assistants"));

  const target = path.join(path.dirname(dataDir), "restored");
  const report = await new Restore({ dataDir }).apply({
    archive: backup.file,
    targetDataDir: target,
  });
  const restored = path.join(target, "assistants");
  assert.equal(
    rows(path.join(restored, "channels.sqlite"), "SELECT name FROM channels")[0].name,
    "Family chat",
  );
  assert.deepEqual(
    rows(path.join(restored, "channels.sqlite"), "SELECT * FROM channel_credentials"),
    [],
  );
  assert.equal(
    rows(path.join(restored, "assistants.sqlite"), "SELECT id FROM assistants")[0].id,
    "home",
  );
  assert.deepEqual(
    rows(path.join(restored, "web-search.sqlite"), "SELECT * FROM perplexity_copy"),
    [],
  );
  assert.equal(fs.existsSync(path.join(restored, "workspaces/home/notes.md")), false);
  assert.equal(fs.existsSync(path.join(restored, "state/credentials/oauth.json")), false);
  assert.ok(report.credentialsNeedingLogin.includes("assistants"));
});

test("credentialed host backups seal assistant secrets with a revocable key", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  const backup = await new Backup({ dataDir }).create({
    withCredentials: true,
    passphrase,
  });
  const id = backup.backup.id;
  const bytes = plaintext(backup.file);
  for (const secret of [botToken, providerKey, oauth, searchCopy])
    assert.equal(bytes.includes(secret), false);
  assert.ok(fs.existsSync(path.join(root, "backup-keys", `${id}.key`)));

  const restore = new Restore({ dataDir });
  const first = path.join(path.dirname(dataDir), "first");
  const report = await restore.apply({
    archive: backup.file,
    targetDataDir: first,
    passphrase,
  });
  const restored = path.join(first, "assistants");
  assert.equal(report.credentialsNeedingLogin.includes("assistants"), false);
  assert.equal(
    rows(
      path.join(restored, "channels.sqlite"),
      "SELECT token FROM channel_credentials",
    )[0].token,
    botToken,
  );
  assert.equal(
    rows(path.join(restored, "web-search.sqlite"), "SELECT key FROM perplexity_copy")[0]
      .key,
    searchCopy,
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(restored, "state/openclaw.json"))).models
      .providers.x.apiKey,
    providerKey,
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(restored, "state/credentials/oauth.json")))
      .refresh,
    oauth,
  );
  assert.equal(
    fs
      .readdirSync(restored, { recursive: true })
      .some((n) => n.endsWith(".agentpier-sealed")),
    false,
  );

  // A later logout or revocation destroys the key; the backup can no longer restore it.
  destroyBackupKeys(root);
  const second = path.join(path.dirname(dataDir), "second");
  const withheld = await restore.apply({
    archive: backup.file,
    targetDataDir: second,
    passphrase,
  });
  const revoked = path.join(second, "assistants");
  assert.ok(withheld.credentialsNeedingLogin.includes("assistants"));
  assert.deepEqual(
    rows(path.join(revoked, "channels.sqlite"), "SELECT * FROM channel_credentials"),
    [],
  );
  assert.deepEqual(
    rows(path.join(revoked, "web-search.sqlite"), "SELECT * FROM perplexity_copy"),
    [],
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(revoked, "state/openclaw.json"))).models
      .providers.x.apiKey,
    undefined,
  );
  assert.equal(fs.existsSync(path.join(revoked, "state/credentials/oauth.json")), false);
});

test("host backups seal OpenClaw's configuration copies and leave out temporaries", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  const copy = (n) =>
    JSON.stringify({
      agents: { defaults: { workspace: path.join(root, "workspaces") } },
      mcp: {
        servers: {
          x: {
            command: "/bin/server",
            env: { TOKEN: `mcp-env-secret-${n}` },
            headers: { Authorization: `Bearer mcp-header-secret-${n}` },
          },
        },
      },
    });
  const copies = ["state/openclaw.json.bak", "state/openclaw.json.last-good"];
  copies.forEach((relative, n) => write(root, relative, copy(n)));
  write(root, "state/openclaw.json.77.partial", copy(9).slice(0, -30));
  for (const withCredentials of [true, false]) {
    const backup = await new Backup({ dataDir }).create({ withCredentials, passphrase });
    const bytes = plaintext(backup.file);
    assert.doesNotMatch(bytes, /mcp-(env|header)-secret/);
    const names = members(backup.file).map((m) => m.path);
    assert.ok(!names.includes("assistants/state/openclaw.json.77.partial"));
    const target = path.join(path.dirname(dataDir), `restored-${withCredentials}`);
    await new Restore({ dataDir }).apply({
      archive: backup.file,
      targetDataDir: target,
      passphrase,
    });
    copies.forEach((relative, n) => {
      const restored = JSON.parse(
        fs.readFileSync(path.join(target, "assistants", relative)),
      );
      // Paths are relocated like those of openclaw.json itself.
      assert.equal(
        restored.agents.defaults.workspace,
        path.join(target, "assistants", "workspaces"),
      );
      const server = restored.mcp.servers.x;
      assert.equal(server.command, "/bin/server");
      if (withCredentials) {
        assert.deepEqual(server.env, { TOKEN: `mcp-env-secret-${n}` });
        assert.deepEqual(server.headers, {
          Authorization: `Bearer mcp-header-secret-${n}`,
        });
      } else assert.equal(JSON.stringify(server).includes("secret"), false);
    });
  }
});

test("restoring an older backup skips unparsable configuration copies", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  write(root, "state/openclaw.json", JSON.stringify({ gateway: { port: 1 } }));
  const backup = await new Backup({ dataDir }).create({ passphrase });
  const archive = loadArchive(backup.file);
  const add = (name, text) => {
    const content = Buffer.from(text);
    archive.files.push({
      path: name,
      mode: 0o600,
      content: content.toString("base64"),
      sha256: createHash("sha256").update(content).digest("hex"),
    });
  };
  // An older capture kept OpenClaw's unfinished atomic-write temporary.
  add("assistants/state/openclaw.json.tmp-1234", '{"gateway": {"port"');
  const older = path.join(path.dirname(dataDir), "older.apbackup");
  fs.writeFileSync(older, encodeArchiveV2(archive));
  await new Restore({ dataDir }).inspect({ archive: older });
  const target = path.join(path.dirname(dataDir), "older-restored");
  await new Restore({ dataDir }).apply({ archive: older, targetDataDir: target });
  const state = path.join(target, "assistants", "state");
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(state, "openclaw.json"))).gateway.port,
    1,
  );
  // The configuration itself stays strict.
  archive.files.find((m) => m.path === "assistants/state/openclaw.json").content =
    Buffer.from("{broken").toString("base64");
  const broken = path.join(path.dirname(dataDir), "broken.apbackup");
  fs.writeFileSync(broken, encodeArchiveV2(archive));
  await assert.rejects(new Restore({ dataDir }).inspect({ archive: broken }), {
    status: 400,
  });
});

test("removing a host backup destroys its assistant key", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  const operations = new Backup({ dataDir });
  const { backup } = await operations.create({ withCredentials: true, passphrase });
  assert.ok(fs.existsSync(path.join(root, "backup-keys", `${backup.id}.key`)));
  operations.remove(backup.id);
  assert.equal(fs.existsSync(path.join(root, "backup-keys", `${backup.id}.key`)), false);
});

test("a dormant data directory gains no assistant folder from a host backup", async (t) => {
  const { dataDir, root } = fixture(t);
  const operations = new Backup({ dataDir });
  assert.equal(operations.plan({}).components.includes("assistants"), false);
  const backup = await operations.create({ withCredentials: true, passphrase });
  assert.equal(fs.existsSync(root), false);
  assert.equal(
    members(backup.file).some((member) => member.path.startsWith("assistants/")),
    false,
  );
});

test("restores reject assistant members outside the backed-up folders", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  for (const name of [
    "assistants/runtimes/openclaw/bin/node",
    "assistants/tls/gateway-key.pem",
    "assistants/backup-keys/x.key",
    "assistants/owner.json",
    "assistants/../accounts.json",
    "assistants/state/../../config.json",
  ])
    assert.equal(isAssistantMember(name), false, name);
  assert.equal(isAssistantMember("assistants/state/openclaw.json"), true);
  const backup = await new Backup({ dataDir }).create({
    withCredentials: true,
    passphrase,
  });
  const archive = loadArchive(backup.file);
  // A sealed member the manifest does not declare is never accepted.
  archive.manifest.assistants.sealed = [];
  const tampered = path.join(path.dirname(dataDir), "tampered.apbackup");
  fs.writeFileSync(tampered, encodeArchiveV2(archive));
  await assert.rejects(new Restore({ dataDir }).inspect({ archive: tampered }), {
    status: 400,
    message: serverMessages.backups.invalidManifest,
  });
});

test("a restore to a new path reinstalls the runtime instead of trusting old paths", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  const backup = await new Backup({ dataDir }).create({
    withCredentials: true,
    passphrase,
  });
  const paths = members(backup.file).map((member) => member.path);
  for (const name of ["runtime.json", "candidate.json", "update.json"])
    assert.equal(paths.includes(`assistants/${name}`), false, name);
  const target = path.join(path.dirname(dataDir), "moved");
  await new Restore({ dataDir }).apply({
    archive: backup.file,
    targetDataDir: target,
    passphrase,
  });
  const restored = path.join(target, "assistants");
  // The user's own cache folder in a workspace comes back with the sealed workspace.
  assert.equal(
    fs.readFileSync(path.join(restored, "workspaces/home/cache/recipe.md"), "utf8"),
    "the user's own cache folder",
  );
  // The opt-in file stays with the data directory; stored agents enable the restore.
  assert.equal(fs.existsSync(path.join(target, "assistant-feature.json")), false);
  assert.deepEqual(readAssistantFeature(target), { enabled: true, error: null });
  assert.equal(needsAssistantMaintenance({ root: restored }), false);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(restored, "state/openclaw.json"))).agents
      .defaults.workspace,
    path.join(restored, "workspaces"),
  );
  await assert.rejects(
    selectedAssistantRuntime({
      dataDir: target,
      download: async () => {
        throw Object.assign(Error("fixture reinstall"), { code: "FIXTURE_REINSTALL" });
      },
    }),
    { code: "FIXTURE_REINSTALL" },
  );
});

test("a host backup waits for a running update and skips unfinished update state", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  let busy = true;
  const operations = new Backup({ dataDir, assistantsBusy: () => busy });
  await assert.rejects(operations.create(), {
    status: 409,
    message: serverMessages.backups.assistantsBusy,
  });
  busy = false;
  // State a crashed update left behind never locks host backups out.
  for (const [name, content] of [
    ["update.json", { phase: "activating" }],
    ["runtime-maintenance.json", { cronEnabled: false }],
  ]) {
    write(root, name, JSON.stringify(content));
    const { file, manifest } = await operations.create();
    assert.ok(manifest.omissions.includes("Agent data skipped: unfinished update state"));
    assert.equal(
      members(file).some((member) => member.path.startsWith("assistants/")),
      false,
    );
    fs.rmSync(path.join(root, name));
    write(root, "update.json", JSON.stringify({ phase: "complete" }));
  }
  // A dormant install is never waited for.
  writeAssistantFeature(dataDir, { enabled: false });
  busy = true;
  await operations.create();
  assert.equal(fs.readdirSync(path.join(root, "backup-keys")).length, 1);
});

test("a restarted backup service removes abandoned work folders", async (t) => {
  const { dataDir } = fixture(t);
  const abandoned = path.join(dataDir, "operations", ".snapshot-abandoned");
  fs.mkdirSync(abandoned, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(abandoned, "copy"), botToken);
  // Removed when the server starts, not by every backup service instance.
  new Backup({ dataDir });
  assert.equal(fs.existsSync(abandoned), true);
  removeAbandonedWork(dataDir);
  assert.equal(fs.existsSync(abandoned), false);
});

async function tampered(dataDir, change) {
  const backup = await new Backup({ dataDir }).create();
  const archive = loadArchive(backup.file);
  change(archive);
  const file = path.join(
    path.dirname(dataDir),
    `tampered-${archive.files.length}.apbackup`,
  );
  fs.writeFileSync(file, encodeArchiveV2(archive));
  return file;
}
function replaceMember(archive, name, text) {
  const member = archive.files.find((entry) => entry.path === name);
  const content = Buffer.from(text);
  member.content = content.toString("base64");
  member.sha256 = createHash("sha256").update(content).digest("hex");
}

test("relocated paths can never leave the restored assistant folder", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  const index = "state/agents/main/sessions/sessions.json";
  write(
    root,
    index,
    JSON.stringify({
      main: { sessionFile: path.join(root, "state/agents/main/sessions/a.jsonl") },
    }),
  );
  // The session index is private content: sealed, and relocated when restored.
  const backup = await new Backup({ dataDir }).create({
    withCredentials: true,
    passphrase,
  });
  assert.equal(
    members(backup.file).some((m) => m.path === `assistants/${index}`),
    false,
  );
  const target = path.join(path.dirname(dataDir), "relocated");
  await new Restore({ dataDir }).apply({
    archive: backup.file,
    targetDataDir: target,
    passphrase,
  });
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(target, "assistants", index))).main.sessionFile,
    path.join(target, "assistants/state/agents/main/sessions/a.jsonl"),
  );

  const restore = new Restore({ dataDir });
  for (const text of [
    JSON.stringify({
      agents: { defaults: { workspace: "$AGENTPIER_ASSISTANTS/../../.." } },
    }),
    "{not json",
  ]) {
    const file = await tampered(dataDir, (archive) =>
      replaceMember(archive, "assistants/state/openclaw.json", text),
    );
    await assert.rejects(restore.inspect({ archive: file }), {
      status: 400,
      message: serverMessages.backups.invalidManifest,
    });
    await assert.rejects(
      restore.apply({
        archive: file,
        targetDataDir: path.join(path.dirname(dataDir), "x"),
      }),
      { status: 400, message: serverMessages.backups.invalidManifest },
    );
  }
});

test("a dormant install gains no key or work folder from a credentialed backup", async (t) => {
  const { dataDir, root } = fixture(t);
  new AssistantStore({ dataDir }).close();
  writeAssistantFeature(dataDir, { enabled: false });
  // Only folders matter; SQLite may add its own journal files beside the database.
  const entries = () =>
    fs
      .readdirSync(root)
      .filter((name) => !/-(wal|shm)$/.test(name))
      .sort();
  const before = entries();
  await new Backup({ dataDir }).create({ withCredentials: true, passphrase });
  assert.deepEqual(entries(), before);
  writeAssistantFeature(dataDir, { enabled: true });
  await new Backup({ dataDir }).create();
  assert.deepEqual(entries(), before);
});

test("large workspaces stay in the backup, streamed from disk", async (t) => {
  const { dataDir, root } = fixture(t);
  assistantData(root);
  write(root, "workspaces/home/large.bin", Buffer.alloc(2 * 1024 * 1024));
  const result = await captureAssistants({
    dataDir,
    id: "8b0c5f0e-8f43-4a8e-9a55-3c2f4c1d0e02",
    withCredentials: false,
    includeHistory: true,
  });
  assert.equal(result.omissions.includes("Agent workspaces too large"), false);
  const large = result.files.find(
    (member) => member.path === "assistants/workspaces/home/large.bin",
  );
  assert.equal(large.size, 2 * 1024 * 1024);
  assert.equal(large.history, true);
  assert.ok(
    result.files.some((member) => member.path === "assistants/assistants.sqlite"),
  );
  assert.ok(
    new Backup({ dataDir })
      .plan({})
      .omissions.includes("Speech connection (Deepgram key and settings)"),
  );
});
