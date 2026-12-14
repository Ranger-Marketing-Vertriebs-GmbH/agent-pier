// The Mods page's pure parts (web/features/mods/mods-model.js): permissions in plain
// words in both languages, the state of a mod and a pending request in words.
import test from "node:test";
import assert from "node:assert/strict";
import { modsCopy as de } from "../../web/lib/i18n/de/mods.js";
import { modsCopy as en } from "../../web/lib/i18n/en/mods.js";
import {
  changedFileItems,
  logLine,
  modName,
  modState,
  permissionItems,
  statusLabel,
  wideningItems,
} from "../../web/features/mods/mods-model.js";
import { MOD_PERMISSIONS } from "../../server/features/mods/mod-manifest.js";

test("permissionItems returns one entry per permission in plain words, de and en", () => {
  const manifest = { permissions: [...MOD_PERMISSIONS] };
  for (const copy of [de, en]) {
    const items = permissionItems(manifest, copy);
    assert.equal(items.length, MOD_PERMISSIONS.length);
    for (const [index, name] of MOD_PERMISSIONS.entries()) {
      assert.equal(items[index].detail, name);
      assert.equal(typeof items[index].label, "string");
      assert.ok(items[index].label.length > 0, name);
      assert.notEqual(items[index].label, name);
    }
  }
  assert.equal(
    permissionItems({ permissions: ["notify"] }, en)[0].label,
    "Send you notifications",
  );
  assert.equal(
    permissionItems({ permissions: ["sessions.start"] }, de)[0].label,
    "Sessions fortsetzen oder neu starten und bestimmen, wie frei sie handeln",
  );
  // The new ones of a pending request are marked.
  const marked = permissionItems({ permissions: ["notify", "storage"] }, en, [
    "permission:storage",
    "tool:echo",
  ]);
  assert.deepEqual(
    marked.map((item) => item.isNew),
    [false, true],
  );
  assert.deepEqual(permissionItems({}, en), []);
  assert.deepEqual(permissionItems(null, en), []);
});

test("statusLabel names each supervisor state, waiting and unknown states", () => {
  assert.equal(statusLabel("running", en).text, "Running");
  assert.equal(statusLabel("running", en).tone, "ok");
  assert.equal(statusLabel({ state: "failed" }, en).text, "Failed");
  assert.equal(statusLabel("failed", en).tone, "error");
  assert.equal(statusLabel("backoff", en).text, "Restarting");
  assert.equal(statusLabel("starting", en).text, "Starting");
  assert.equal(statusLabel("stopped", en).text, "Stopped");
  assert.equal(statusLabel("pending", en).text, "Waiting for approval");
  assert.equal(statusLabel("pending", de).text, "Wartet auf Bestätigung");
  assert.equal(statusLabel("whatever", en).text, "Stopped");
});

test("modState prefers waiting for approval for a mod that is not installed yet", () => {
  const pending = { revision: "0123456789abcdef", widening: ["new"], changedFiles: [] };
  assert.equal(modState({ revision: null, pending, status: "stopped" }), "pending");
  assert.equal(modState({ revision: "a", pending, status: "running" }), "running");
  assert.equal(modState({ revision: "a", pending: null, status: "failed" }), "failed");
});

test("wideningItems and changedFileItems put a pending request in words", () => {
  const pending = {
    widening: ["new", "permission:sessions.start", "tool:echo_back"],
    changedFiles: ["added: server.js", "changed: lib/a.js", "removed: old.js", "odd"],
  };
  assert.deepEqual(wideningItems(pending, en), [
    "New mod",
    "New permission: Resume or start sessions and choose how freely they act",
    "New tool: echo_back",
  ]);
  assert.deepEqual(
    changedFileItems(pending, en).map(({ kind, path }) => [kind, path]),
    [
      ["Added", "server.js"],
      ["Changed", "lib/a.js"],
      ["Removed", "old.js"],
      ["", "odd"],
    ],
  );
  assert.deepEqual(wideningItems(null, en), []);
  assert.deepEqual(changedFileItems({}, en), []);
});

test("a mod not installed yet is shown by its pending request, an installed one by its own", () => {
  const pending = { revision: "b", manifest: { name: "Second try", version: "0.2.0" } };
  const fresh = { id: "echo", revision: null, manifest: { name: "First try" }, pending };
  assert.equal(modName(fresh), "Second try");
  // As the server sends it now: no installed manifest before the first approval.
  assert.equal(modName({ ...fresh, manifest: null }), "Second try");
  // A stray top-level manifest without a revision is never shown.
  assert.equal(modName({ ...fresh, pending: null }), "echo");
  assert.equal(modName({ ...fresh, revision: "a", manifest: { name: "Echo" } }), "Echo");
  assert.equal(
    modName({ id: "echo", revision: null, manifest: null, pending: null }),
    "echo",
  );
});

test("logLine shows a stored ISO time in local time and leaves the rest as written", () => {
  const at = new Date(2026, 11, 14, 9, 5, 7); // local time
  const line = `${at.toISOString()} AgentPier: started revision 01234567 (enabled).`;
  assert.equal(
    logLine(line),
    "2026-12-14 09:05:07 AgentPier: started revision 01234567 (enabled).",
  );
  assert.equal(
    logLine(`${at.toISOString()}   <b>x</b> `),
    "2026-12-14 09:05:07   <b>x</b> ",
  );
  // Lines written before times were stored stay as they are.
  assert.equal(logLine("echo ready"), "echo ready");
  assert.equal(logLine(42), "42");
});
