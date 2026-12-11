import test from "node:test";
import assert from "node:assert/strict";
import { setLanguage } from "../../web/lib/i18n/index.js";
import {
  elsewhereRows,
  needsLoginLabel,
  reportValue,
} from "../../web/features/operations/restore-report.js";

test("a restore report names MCP servers that need their values in both languages", (t) => {
  t.after(() => setLanguage("de"));
  setLanguage("en");
  assert.equal(needsLoginLabel("mcp:docs"), "MCP server docs (enter values again)");
  assert.equal(
    needsLoginLabel("mcp-address:docs"),
    "MCP server docs (enter the token in its address again)",
  );
  assert.equal(needsLoginLabel("provider:p1"), "provider:p1");
  assert.equal(needsLoginLabel("assistants"), "assistants");
  setLanguage("de");
  assert.equal(needsLoginLabel("mcp:docs"), "MCP-Server docs (Werte neu eingeben)");
  assert.equal(
    needsLoginLabel("mcp-address:docs"),
    "MCP-Server docs (Token in der Adresse neu eingeben)",
  );
});

test("a restore report names users who need a new password in both languages", (t) => {
  t.after(() => setLanguage("de"));
  setLanguage("en");
  assert.equal(needsLoginLabel("user:Anna K"), "User Anna K (set a new password)");
  assert.equal(
    reportValue("credentialsNeedingLogin", ["user:Anna K", "mcp:docs"]),
    "User Anna K (set a new password), MCP server docs (enter values again)",
  );
  setLanguage("de");
  assert.equal(
    needsLoginLabel("user:Anna K"),
    "Benutzer Anna K (neues Passwort vergeben)",
  );
});

test("a restore report shows yes or no instead of raw booleans", (t) => {
  t.after(() => setLanguage("de"));
  setLanguage("en");
  assert.equal(reportValue("credentialsRestored", true), "Yes");
  assert.equal(reportValue("credentialsRestored", false), "No");
  assert.equal(reportValue("importedRuns", 2), "2");
  assert.equal(
    reportValue("credentialsNeedingLogin", ["mcp:docs", "p1"]),
    "MCP server docs (enter values again), p1",
  );
  assert.equal(reportValue("changedFilesLeftOut", ["a", "b"]), "a, b");
  setLanguage("de");
  assert.equal(reportValue("credentialsRestored", true), "Ja");
  assert.equal(reportValue("credentialsRestored", false), "Nein");
});

test("a restore report names a Plane connection that needs its key by name", (t) => {
  t.after(() => setLanguage("de"));
  setLanguage("en");
  assert.equal(
    needsLoginLabel("ticket-source:c1:Plane: Work"),
    "Plane connection Plane: Work (enter the API key again)",
  );
  // An entry without a name keeps its id.
  assert.equal(needsLoginLabel("ticket-source:c1"), "ticket-source:c1");
  setLanguage("de");
  assert.equal(
    needsLoginLabel("ticket-source:c1:Plane"),
    "Plane-Verbindung Plane (API-Schlüssel neu eingeben)",
  );
});

test("a restore report lists logins without their secret per kind in both languages", (t) => {
  t.after(() => setLanguage("de"));
  const result = {
    secretsElsewhere: {
      mailAccounts: ["Office mail"],
      providerConnections: ["Router A", "Router B"],
      unchecked: ["braveKey", "unknown-kind"],
    },
  };
  setLanguage("en");
  assert.deepEqual(elsewhereRows(result), [
    ["Email accounts without their password", "Office mail (enter the password again)"],
    [
      "Provider connections with their key in the key vault",
      "Router A, Router B (kept in the key vault of the installation the backup came from; enter again unless this data directory uses that vault)",
    ],
    ["Could not be checked", "Web search key in the key vault"],
  ]);
  setLanguage("de");
  assert.deepEqual(elsewhereRows(result)[0], [
    "E-Mail-Zugänge ohne ihr Passwort",
    "Office mail (Passwort neu eingeben)",
  ]);
  assert.match(elsewhereRows(result)[1][1], /Key-Vault der Installation/);
  assert.deepEqual(elsewhereRows({}), []);
  assert.deepEqual(elsewhereRows({ secretsElsewhere: {} }), []);
});
