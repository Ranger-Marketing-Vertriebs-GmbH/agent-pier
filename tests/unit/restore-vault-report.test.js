// The restore report's scan for logins that came back without their secret
// (restore-vault-report.js): one fixture per kind, in the layout a restore stage has.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  SECRETS_NEVER_IN_BACKUP,
  secretsElsewhere,
} from "../../server/features/operations/restore-vault-report.js";
import { HEADER_MARKER_PREFIX } from "../../server/features/mcp-servers/mcp-header-markers.js";
import { SshPasswordStore } from "../../server/features/ssh/ssh-password-store.js";

// Synthetic references and values: none looks like a real key or token.
const REF = "00000000-0000-4000-8000-000000000001";
const PLAIN = "plain-test-value";
const uuid = (n) => `00000000-0000-4000-8000-00000000010${n}`;
const [H1, H2, H3, R1, R2] = [1, 2, 3, 4, 5].map(uuid);

function stage(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "restore-vault-report-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, name, value) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), {
    mode: 0o600,
  });
}

function sqlite(root, name, sql) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
  return file;
}

test("an empty stage has nothing elsewhere", (t) => {
  assert.deepEqual(secretsElsewhere(stage(t)), {});
  assert.deepEqual(SECRETS_NEVER_IN_BACKUP, ["mcpOAuthLogins", "speechKeys"]);
});

test("email accounts without a revision are named", (t) => {
  const root = stage(t);
  write(root, "mail/mail-restore.json", {
    version: 1,
    accounts: [
      { id: "a1", name: "Office mail", credentialRevision: null },
      { id: "a2", name: "Kept mail", credentialRevision: "r1" },
    ],
  });
  assert.deepEqual(secretsElsewhere(root), { mailAccounts: ["Office mail"] });
});

test("SFTP hosts with a revision but no password file are named", (t) => {
  const root = stage(t);
  write(root, "ssh/sftp-restore.json", {
    version: 1,
    hosts: [
      { id: H1, name: "Vault host", credentialRevision: R1 },
      { id: H2, name: "File host", credentialRevision: R2 },
      { id: H3, name: "No password", credentialRevision: null },
    ],
  });
  new SshPasswordStore({ root: path.join(root, "ssh") }).write(H2, R2, PLAIN);
  assert.deepEqual(secretsElsewhere(root), { sftpHosts: ["Vault host"] });
});

test("provider connections, accounts and GitHub connections with references are named", (t) => {
  const root = stage(t);
  write(root, "provider-connections.json", [
    { id: "p1", name: "Router by reference" },
    { id: "p2", name: "Router with key" },
    { id: "../p3", name: "Crafted id" },
  ]);
  write(root, "provider-connection-secrets/p1.json", { vaultRefs: { key: REF } });
  write(root, "provider-connection-secrets/p2.json", { apiKey: PLAIN });
  write(root, "accounts.json", [
    { id: "acc1", name: "Own key account" },
    { id: "acc2", name: "Internal", internal: { kind: "provider-connection" } },
  ]);
  write(root, "profiles/acc1/secret.json", { vaultRefs: { key: REF } });
  write(root, "profiles/acc2/secret.json", { vaultRefs: { key: REF } });
  write(root, "repositories.json", {
    credentials: [
      { id: "g1", name: "Work GitHub" },
      { id: "g2", name: "Token GitHub" },
    ],
  });
  write(root, "repository-secrets/g1.json", {
    vaultRefs: { "https://github.com": REF },
  });
  write(root, "repository-secrets/g2.json", { token: PLAIN });
  assert.deepEqual(secretsElsewhere(root), {
    providerConnections: ["Router by reference"],
    accounts: ["Own key account"],
    githubConnections: ["Work GitHub"],
  });
});

test("Telegram channels, agents' bots, the Brave key and MCP headers by reference are named", (t) => {
  const root = stage(t);
  const body = (username) => JSON.stringify({ username }).replaceAll("'", "''");
  sqlite(
    root,
    "assistants/channels.sqlite",
    `CREATE TABLE channels(id TEXT PRIMARY KEY, body TEXT NOT NULL);
     CREATE TABLE channel_vault_refs(id TEXT PRIMARY KEY, ref TEXT NOT NULL);
     CREATE TABLE native_telegram(assistant_id TEXT PRIMARY KEY, body TEXT NOT NULL);
     CREATE TABLE native_telegram_vault_refs(assistant_id TEXT PRIMARY KEY, ref TEXT NOT NULL);
     INSERT INTO channels VALUES ('c1','${body("team_channel_bot")}'), ('c2','${body("file_bot")}');
     INSERT INTO channel_vault_refs VALUES ('c1','${REF}');
     INSERT INTO native_telegram VALUES ('ag1','${body("helper_agent_bot")}'), ('ag2','not json');
     INSERT INTO native_telegram_vault_refs VALUES ('ag1','${REF}'), ('ag2','${REF}');`,
  );
  sqlite(
    root,
    "assistants/web-search.sqlite",
    `CREATE TABLE brave_vault_ref(id INTEGER PRIMARY KEY, ref TEXT NOT NULL);
     INSERT INTO brave_vault_ref VALUES (1,'${REF}');`,
  );
  const db = new DatabaseSync(
    sqlite(
      root,
      "mcp-servers/servers.sqlite",
      `CREATE TABLE servers(id TEXT PRIMARY KEY, name TEXT NOT NULL);
       CREATE TABLE server_secrets(server_id TEXT, kind TEXT, name TEXT, value TEXT);
       INSERT INTO servers VALUES ('s1','vaulted-server'), ('s2','plain-server');`,
    ),
  );
  const insert = db.prepare("INSERT INTO server_secrets VALUES (?,?,?,?)");
  insert.run("s1", "header", "X-Test", `${HEADER_MARKER_PREFIX}${REF}`);
  insert.run("s1", "header", "X-Other", `${HEADER_MARKER_PREFIX}${REF}`);
  insert.run("s2", "header", "X-Test", PLAIN);
  insert.run("s2", "env", "VALUE", `${HEADER_MARKER_PREFIX}${REF}`);
  db.close();
  assert.deepEqual(secretsElsewhere(root), {
    telegramChannels: ["@team_channel_bot"],
    agentBots: ["@helper_agent_bot", "ag2"],
    braveKey: ["Brave Search"],
    mcpHeaders: ["vaulted-server"],
  });
});

test("a store that cannot be read is named as not checked; the others still answer", (t) => {
  const root = stage(t);
  write(root, "accounts.json", "{not json");
  write(root, "assistants/web-search.sqlite", "not a database");
  write(root, "mail/mail-restore.json", {
    version: 1,
    accounts: [{ id: "a1", name: "Office mail", credentialRevision: null }],
  });
  assert.deepEqual(secretsElsewhere(root), {
    mailAccounts: ["Office mail"],
    unchecked: ["accounts", "braveKey"],
  });
});

test("names lose control characters and never carry a secret", (t) => {
  const root = stage(t);
  write(root, "repositories.json", { credentials: [{ id: "g1", name: "Line\nbreak" }] });
  write(root, "repository-secrets/g1.json", { vaultRefs: { x: REF } });
  const report = secretsElsewhere(root);
  assert.deepEqual(report, { githubConnections: ["Linebreak"] });
  assert.equal(JSON.stringify(report).includes(REF), false);
});
