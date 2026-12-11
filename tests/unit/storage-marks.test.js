// The storage mark of each list entry (web/features/connections/storage-marks.js,
// shown by web/components/StorageMark.jsx): "vault" or "file" with the reason the opened
// entry shows, and no mark without a key vault, without a secret, or for a secret the
// vault no longer holds.
import test from "node:test";
import assert from "node:assert/strict";
import { getLanguage, setLanguage } from "../../web/lib/i18n/index.js";
import {
  githubStorage,
  keyStorage,
  mailStorage,
  mcpStorage,
  sftpPasswordStorage,
  sshKeyStorage,
  telegramTokenStorage,
} from "../../web/features/connections/storage-marks.js";
import * as deComponents from "../../web/lib/i18n/de/components.js";
import * as enComponents from "../../web/lib/i18n/en/components.js";

const before = getLanguage();
setLanguage("en", { persist: false });
test.after(() => setLanguage(before, { persist: false }));

const vault = { storage: "vault", reason: "" };

test("an SSH key: where the server says it is; nothing without a vault", () => {
  const fileMark = {
    storage: "file",
    reason: "This key could not be moved into the vault and is still a file.",
  };
  assert.deepEqual(sshKeyStorage({ id: "k", storage: "vault" }, true), vault);
  assert.deepEqual(sshKeyStorage({ id: "k", storage: "file" }, true), fileMark);
  // A moved key with a leftover legacy copy: its badge names the problem, not a file.
  assert.deepEqual(
    sshKeyStorage({ id: "k", storage: "vault", needsAttention: true }, true),
    vault,
  );
  // Not moved (the vault was down at the start): no flag, still a file.
  assert.deepEqual(sshKeyStorage({ id: "k", storage: "file" }, true), fileMark);
  assert.equal(
    sshKeyStorage({ id: "k", storage: "missing", needsAttention: true }, true),
    null,
  );
  assert.equal(sshKeyStorage({ id: "k" }, true), null);
  assert.equal(sshKeyStorage({ id: "k", storage: "vault" }, false), null);
});

test("an SFTP password: vault, a file with its reason, no mark for key sign-in", () => {
  const value = { mode: "vault", passwordsInVault: true };
  const access = { type: "sftp", auth: "password", hasPassword: true };
  assert.deepEqual(
    sftpPasswordStorage({ ...access, passwordInVault: true }, value),
    vault,
  );
  assert.deepEqual(
    sftpPasswordStorage({ ...access, passwordNeedsAttention: true }, value),
    {
      storage: "file",
      reason:
        "The password could not be moved into the key vault. Restart AgentPier; if it stays a file, enter it again.",
    },
  );
  assert.match(
    sftpPasswordStorage(access, { mode: "vault", passwordsInVault: false }).reason,
    /does not hold SFTP passwords yet/,
  );
  assert.match(sftpPasswordStorage(access, value).reason, /^Restart AgentPier/);
  assert.equal(sftpPasswordStorage({ ...access, passwordInVault: true }, null), null);
  assert.equal(sftpPasswordStorage(access, { mode: "file" }), null);
  assert.equal(sftpPasswordStorage({ ...access, hasPassword: false }, value), null);
  assert.equal(sftpPasswordStorage({ type: "sftp", auth: "key" }, value), null);
  assert.equal(sftpPasswordStorage({ type: "ssh", auth: "key" }, value), null);
  // Found neither as a file nor in the vault: its own warning asks for it again.
  const missing = { passwordInVault: true, passwordNeedsAttention: true };
  assert.equal(
    sftpPasswordStorage({ ...access, ...missing, passwordMissing: true }, value),
    null,
  );
});

test("a GitHub token: vault, file with its reason, nothing without a token or vault", () => {
  assert.deepEqual(
    githubStorage({ hasSecret: true, tokenStorage: "vault" }, true),
    vault,
  );
  assert.deepEqual(
    githubStorage(
      { hasSecret: true, tokenStorage: "file", tokenFileReason: "host-unsupported" },
      true,
    ).storage,
    "file",
  );
  assert.match(
    githubStorage({ hasSecret: true, tokenStorage: "file" }, true).reason,
    /^Token is a readable file/,
  );
  // File mode reports "file" for every token: no mark.
  assert.equal(githubStorage({ hasSecret: true, tokenStorage: "file" }, false), null);
  assert.equal(githubStorage({ hasSecret: false, tokenStorage: "file" }, true), null);
  assert.equal(githubStorage({ hasSecret: true, tokenStorage: "missing" }, true), null);
});

test("a provider, account or service key follows its record", () => {
  assert.deepEqual(keyStorage(true, "vault", null), vault);
  assert.deepEqual(keyStorage(true, "file", "plain-http"), {
    storage: "file",
    reason:
      "Key is a readable file: the endpoint uses plain HTTP, which the key vault does not send keys over.",
  });
  assert.equal(keyStorage(false, "vault", null), null);
  assert.equal(keyStorage(true, null, null), null);
  assert.equal(keyStorage(true, "missing", null), null);
});

// The server names a Telegram bot's keyStorage only in vault mode (key-storage-view.js).
test("a Telegram bot token follows its channel or bot record", () => {
  assert.deepEqual(
    telegramTokenStorage({ keyStorage: "vault", keyFileReason: null }),
    vault,
  );
  const mark = telegramTokenStorage({
    keyStorage: "file",
    keyFileReason: "outside-limits",
  });
  assert.equal(mark.storage, "file");
  assert.match(mark.reason, /^Bot token is a readable file: .+\.$/);
  assert.deepEqual(telegramTokenStorage({ keyStorage: "file", keyFileReason: null }), {
    storage: "file",
    reason: "Bot token is a readable file.",
  });
  assert.equal(telegramTokenStorage({ keyStorage: "missing" }), null);
  assert.equal(telegramTokenStorage({ keyStorage: null, keyFileReason: null }), null);
  assert.equal(telegramTokenStorage({}), null);
  assert.equal(telegramTokenStorage(null), null);
});

test("an email password follows its account", () => {
  assert.deepEqual(mailStorage({ passwordStorage: "vault" }, true), vault);
  assert.deepEqual(
    mailStorage({ passwordStorage: "file", passwordFileReason: "insecure" }, true),
    {
      storage: "file",
      reason: "Password stays a file: the account uses an unencrypted connection.",
    },
  );
  assert.equal(mailStorage({ passwordStorage: "vault" }, false), null);
  assert.equal(mailStorage({ passwordStorage: "missing" }, true), null);
});

test("an MCP server: a file when headers or login are one, else the vault, else none", () => {
  assert.deepEqual(mcpStorage({ headerStorage: "vault" }, true), vault);
  assert.deepEqual(mcpStorage({ oauthStorage: "vault", auth: "oauth" }, true), vault);
  const mixed = mcpStorage(
    { headerStorage: "vault", oauthStorage: "file", oauthFileReason: "insecure-url" },
    true,
  );
  assert.equal(mixed.storage, "file");
  assert.equal(
    mixed.reason,
    "The login stays in a file: the server or its sign-in service is not HTTPS.",
  );
  const both = mcpStorage(
    { headerStorage: "file", oauthStorage: "file", oauthFileReason: "no-refresh" },
    true,
  );
  assert.match(both.reason, /^Headers stay in a file\. The login stays in a file/);
  assert.equal(mcpStorage({ transport: "stdio" }, true), null);
  // A part the vault no longer holds gets no mark, unless another part is a file.
  assert.equal(
    mcpStorage({ headerStorage: "vault", oauthStorage: "missing", auth: "oauth" }, true),
    null,
  );
  assert.equal(mcpStorage({ headerStorage: "missing" }, true), null);
  assert.equal(
    mcpStorage(
      { headerStorage: "missing", oauthStorage: "file", oauthFileReason: "insecure-url" },
      true,
    ).storage,
    "file",
  );
  assert.equal(mcpStorage({ headerStorage: "vault" }, false), null);
});

test("the mark's own words in both languages", () => {
  assert.deepEqual(
    [enComponents.storageMarkCopy.vault, enComponents.storageMarkCopy.file],
    ["Key vault", "File"],
  );
  assert.deepEqual(
    [deComponents.storageMarkCopy.vault, deComponents.storageMarkCopy.file],
    ["Key-Vault", "Datei"],
  );
});
