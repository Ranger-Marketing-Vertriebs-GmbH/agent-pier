// Where a provider key is kept, as the connection list, the connection's page and a
// catalog-provider account show it (web/features/provider-connections/key-storage.js),
// and the key a vaulted connection needs again when its slots change
// (endpoint-draft.js keyReentryRequired, mirroring the server's keyFits).
import test from "node:test";
import assert from "node:assert/strict";
import { keyStorageLine } from "../../web/features/provider-connections/key-storage.js";
import { keyReentryRequired } from "../../web/features/provider-connections/endpoint-draft.js";
import { connectionSummary } from "../../web/features/provider-connections/connection-summary.js";
import { providerCopy } from "../../web/lib/i18n/messages/providers.js";
import * as de from "../../web/lib/i18n/de/providers.js";
import * as en from "../../web/lib/i18n/en/providers.js";
import * as deRepositories from "../../web/lib/i18n/de/repositories.js";
import * as enRepositories from "../../web/lib/i18n/en/repositories.js";

const m = en.providerCopy.keyStorage;

test("keyStorageLine", () => {
  assert.equal(keyStorageLine({ keyStorage: null }, "account", m), null);
  assert.equal(
    keyStorageLine({ keyStorage: "vault" }, "connection", m),
    "Key in the key vault.",
  );
  assert.equal(
    keyStorageLine({ keyStorage: "file", keyFileReason: "plain-http" }, "connection", m),
    "Key is a readable file: the endpoint uses plain HTTP, which the key vault does not send keys over.",
  );
  assert.match(
    keyStorageLine({ keyStorage: "missing" }, "account", m),
    /Edit the account/,
  );
  assert.equal(
    keyStorageLine({ keyStorage: "missing" }, "connection", m),
    "Key is no longer in the key vault. Edit the connection and enter the key again.",
  );
});

test("a record without the field, or in file mode, has no line", () => {
  assert.equal(keyStorageLine({ hasSecret: true }, "connection", m), null);
  assert.equal(keyStorageLine({ keyStorage: undefined }, "account", m), null);
  assert.equal(keyStorageLine(null, "connection", m), null);
});

test("a reason named like an object member renders the generic file line", () => {
  for (const reason of ["toString", "constructor", "__proto__", "hasOwnProperty"]) {
    assert.equal(
      keyStorageLine({ keyStorage: "file", keyFileReason: reason }, "connection", m),
      "Key is a readable file.",
    );
    assert.equal(
      enRepositories.credentialListCopy.tokenStorage.file(reason),
      "Token is a readable file.",
    );
    assert.equal(
      deRepositories.credentialListCopy.tokenStorage.file(reason),
      "Token ist eine lesbare Datei.",
    );
  }
});

test("a file without a reason, or with one this app does not know, still says file", () => {
  for (const reason of [null, undefined, "some-future-reason"])
    assert.equal(
      keyStorageLine({ keyStorage: "file", keyFileReason: reason }, "connection", m),
      "Key is a readable file.",
    );
});

// The shared reasons read as GitHub's do: one wording per reason in each language.
for (const [language, catalog, repositories] of [
  ["en", en, enRepositories],
  ["de", de, deRepositories],
]) {
  test(`${language}: the shared reasons reuse the GitHub wording`, () => {
    const { file, vault, missingConnection, missingAccount } =
      catalog.providerCopy.keyStorage;
    assert.ok(vault && missingConnection && missingAccount);
    assert.notEqual(missingConnection, missingAccount);
    const reasons = repositories.tokenFileReasonCopy;
    assert.ok(Object.keys(reasons).length >= 7);
    for (const [reason, text] of Object.entries(reasons)) {
      assert.ok(file(reason).includes(text), reason);
      assert.ok(
        repositories.credentialListCopy.tokenStorage.file(reason).includes(text),
        reason,
      );
    }
    assert.notEqual(file("plain-http"), file("unknown"));
    assert.doesNotMatch(file("plain-http"), /undefined/);
  });
}

test("German texts", () => {
  const g = de.providerCopy.keyStorage;
  assert.equal(
    keyStorageLine({ keyStorage: "vault" }, "connection", g),
    "Schlüssel im Key-Vault.",
  );
  assert.equal(
    keyStorageLine({ keyStorage: "file", keyFileReason: "plain-http" }, "connection", g),
    "Schlüssel ist eine lesbare Datei: Der Endpunkt nutzt unverschlüsseltes HTTP, über das der Key-Vault keine Schlüssel sendet.",
  );
  assert.equal(
    keyStorageLine({ keyStorage: "missing" }, "connection", g),
    "Der Schlüssel ist nicht mehr im Key-Vault. Bearbeite den Zugang und gib den Schlüssel erneut ein.",
  );
  assert.match(
    keyStorageLine({ keyStorage: "missing" }, "account", g),
    /Bearbeite das Konto/,
  );
});

const saved = {
  openaiBaseUrl: "https://gpu.example.test/v1",
  anthropicBaseUrl: null,
  authHeader: null,
};
const form = (patch = {}) => ({
  openaiBaseUrl: "https://gpu.example.test/v1",
  anthropicBaseUrl: "",
  authHeader: "",
  ...patch,
});
const required = (keyStorage, draft, apiKey = "", removeApiKey = false) =>
  keyReentryRequired({
    connection: { hasSecret: true, keyStorage, endpoint: saved },
    draft,
    apiKey,
    removeApiKey,
  });

test("the connection list keeps the missing-key line of a marker outside vault mode", () => {
  const stale = { providerId: "openrouter", hasSecret: false, launchable: false };
  const missing = providerCopy.keyStorage.missingConnection;
  assert.equal(connectionSummary({ ...stale, keyStorage: "missing" }).at(-1), missing);
  assert.notEqual(connectionSummary(stale).at(-1), missing);
});

test("a marker connection with a changed origin needs the key again", () => {
  const moved = form({ openaiBaseUrl: "https://other.example.test/v1" });
  for (const storage of ["vault", "missing", "file", null]) {
    assert.equal(required(storage, moved), true, storage);
    assert.equal(required(storage, moved, "new-key-123"), false, storage);
    assert.equal(required(storage, moved, "", true), false, storage);
  }
  assert.equal(required("vault", form()), false);
  // A marker outside vault mode holds no usable key, yet the server keeps its slots.
  const stale = { hasSecret: false, keyStorage: "missing", endpoint: saved };
  assert.equal(
    keyReentryRequired({
      connection: stale,
      draft: moved,
      apiKey: "",
      removeApiKey: false,
    }),
    true,
  );
});

test("a marker's key header or a new slot needs the key again; a plaintext key keeps the origin rule", () => {
  const header = form({ authHeader: "api-key" });
  const slot = form({ anthropicBaseUrl: "https://gpu.example.test" });
  const path = form({ openaiBaseUrl: "https://gpu.example.test/api/v1" });
  for (const storage of ["vault", "missing"]) {
    assert.equal(required(storage, header), true, storage);
    assert.equal(required(storage, slot), true, storage);
    assert.equal(required(storage, path), false, storage);
    // The header's case and blanks do not matter, as the server lower-cases and trims.
    assert.equal(required(storage, form({ authHeader: "  " })), false, storage);
  }
  for (const storage of ["file", null, undefined]) {
    assert.equal(required(storage, header), false, String(storage));
    assert.equal(required(storage, slot), false, String(storage));
  }
  const withHeader = {
    hasSecret: true,
    keyStorage: "vault",
    endpoint: { ...saved, authHeader: "api-key" },
  };
  assert.equal(
    keyReentryRequired({
      connection: withHeader,
      draft: form({ authHeader: "API-Key" }),
      apiKey: "",
      removeApiKey: false,
    }),
    false,
  );
});
