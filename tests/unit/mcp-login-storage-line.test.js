// Where an MCP server's OAuth login is kept, as the server list shows it
// (web/features/mcp-servers/McpOAuthStatus.jsx through oauth-storage.js).
import test from "node:test";
import assert from "node:assert/strict";
import {
  oauthInVault,
  oauthStorageLine,
} from "../../web/features/mcp-servers/oauth-storage.js";
import * as en from "../../web/lib/i18n/en/mcp-oauth.js";
import * as de from "../../web/lib/i18n/de/mcp-oauth.js";
import { getLanguage, setLanguage } from "../../web/lib/i18n/index.js";

const reasons = [
  "update-needed",
  "no-forwarder",
  "proxy-or-ca",
  "no-vault",
  "vault-unreachable",
  "vault-full",
  "vault-refused",
  "insecure-url",
  "endpoint-unknown",
  "confidential-client",
  "no-refresh",
  "outside-limits",
];

// Runs `check` in `language` and restores the language before.
function inLanguage(language, check) {
  const previous = getLanguage();
  setLanguage(language, { persist: false });
  try {
    check();
  } finally {
    setLanguage(previous, { persist: false });
  }
}

test("the English storage line", () => {
  inLanguage("en", () => {
    const line = (oauthStorage, oauthFileReason) =>
      oauthStorageLine({ oauthStorage, oauthFileReason });
    assert.equal(line("vault"), "The login is kept in the key vault, which renews it.");
    assert.equal(
      line("file", "no-refresh"),
      "The login stays in a file: the server issued no renewal token.",
    );
    assert.equal(
      line("missing", "vault-unreachable"),
      "The login is in the key vault, which is not available: the key vault is not running.",
    );
    assert.equal(
      line("missing"),
      "The login is no longer in the key vault. Log in again.",
    );
    assert.equal(line("missing", "something-new"), line("missing"));
    assert.equal(line("file", "toString"), "The login stays in a file.");
    assert.equal(line(null), null);
    assert.equal(line(undefined), null);
  });
});

test("the German storage line says Key-Vault", () => {
  inLanguage("de", () => {
    assert.equal(
      oauthStorageLine({ oauthStorage: "vault" }),
      "Die Anmeldung liegt im Key-Vault, der sie erneuert.",
    );
    assert.equal(
      oauthStorageLine({ oauthStorage: "file", oauthFileReason: "vault-full" }),
      "Die Anmeldung bleibt in einer Datei: Der Key-Vault ist voll.",
    );
    assert.equal(
      oauthStorageLine({ oauthStorage: "missing" }),
      "Die Anmeldung ist nicht mehr im Key-Vault. Melde dich erneut an.",
    );
    assert.equal(oauthStorageLine({}), null);
  });
});

test("the German reasons read as sentences", () => {
  const file = (reason) =>
    de.mcpOAuthCopy.storage
      .file(reason)
      .replace("Die Anmeldung bleibt in einer Datei: ", "");
  assert.deepEqual(
    Object.fromEntries(
      [
        "update-needed",
        "no-vault",
        "vault-unreachable",
        "vault-full",
        "vault-refused",
        "insecure-url",
        "endpoint-unknown",
        "confidential-client",
        "no-refresh",
        "outside-limits",
      ].map((reason) => [reason, file(reason)]),
    ),
    {
      "update-needed": "Der Key-Vault braucht ein Update.",
      "no-vault": "Der Key-Vault ist nicht eingerichtet.",
      "vault-unreachable": "Der Key-Vault läuft nicht.",
      "vault-full": "Der Key-Vault ist voll.",
      "vault-refused": "Der Key-Vault hat es abgelehnt.",
      "insecure-url": "Der Server oder sein Anmeldedienst verwendet kein HTTPS.",
      "endpoint-unknown":
        "Die Anmeldung zieht bei ihrer nächsten Erneuerung in den Key-Vault um.",
      "confidential-client": "Der Server hat ein Client-Secret ausgestellt.",
      "no-refresh": "Der Server hat kein Erneuerungstoken ausgestellt.",
      "outside-limits": "Ein Wert, den der Key-Vault nicht annimmt.",
    },
  );
});

test("the badge shows only for a login in the key vault", () => {
  assert.equal(oauthInVault({ oauthStorage: "vault" }), true);
  for (const oauthStorage of ["file", "missing", null, undefined])
    assert.equal(oauthInVault({ oauthStorage }), false, String(oauthStorage));
  assert.equal(en.mcpOAuthCopy.storage.badge, "In the key vault");
  assert.equal(de.mcpOAuthCopy.storage.badge, "Im Key-Vault");
});

test("every reason has its own text in both languages", () => {
  for (const copy of [en.mcpOAuthCopy.storage, de.mcpOAuthCopy.storage]) {
    for (const reason of reasons) {
      assert.notEqual(copy.file(reason), copy.file(null), reason);
      assert.notEqual(copy.missing(reason), copy.missing(null), reason);
      assert.match(copy.file(reason), /: .+\.$/, reason);
    }
    // Pairwise different: no two reasons share a text.
    assert.equal(new Set(reasons.map(copy.file)).size, reasons.length);
    assert.equal(new Set(reasons.map(copy.missing)).size, reasons.length);
  }
});
