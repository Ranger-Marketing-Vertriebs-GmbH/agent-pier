import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  mcpEntries,
  mergeMcpSections,
} from "../../server/features/extensions/mcp-section.js";
import { mergeShared } from "../../server/features/cli-profiles/configuration.js";
import { withoutForeignEntries } from "../../server/features/cli-profiles/foreign-entries.js";
import { publicMcp } from "../../server/features/extensions/mcp-config.js";
import { centralFromNative } from "../../server/features/mcp-servers/cli-native.js";

const local = (command) => ({ type: "local", command: [command] });

// As OpenCode 2.7.0 reads a file that holds both formats: `mcp.servers` wins by name.
test("servers of both formats, the OpenCode 2 one winning", () => {
  const data = {
    mcp: {
      docs: local("old"),
      mine: local("mine"),
      timeout: { execution: 5 },
      servers: { docs: local("new") },
    },
  };
  assert.deepEqual(mcpEntries("opencode", data, "mcp"), {
    docs: local("new"),
    mine: local("mine"),
  });
  // A server of the old format may carry either reserved name.
  const reserved = { mcp: { servers: local("a"), timeout: local("b") } };
  assert.deepEqual(Object.keys(mcpEntries("opencode", reserved, "mcp")), [
    "servers",
    "timeout",
  ]);
  assert.deepEqual(mcpEntries("claude", { mcpServers: { a: 1 } }, "mcpServers"), {
    a: 1,
  });
});

test("merging shared sections keeps the primary's server in either format", () => {
  const primary = { docs: local("primary"), servers: { a: local("a") } };
  const fallback = {
    other: local("other"),
    servers: { docs: local("stale"), b: local("b") },
  };
  const merged = mergeMcpSections(primary, fallback);
  assert.deepEqual(mcpEntries("opencode", { mcp: merged }, "mcp"), {
    other: local("other"),
    docs: local("primary"),
    a: local("a"),
    b: local("b"),
  });
  assert.deepEqual(mergeShared({ mcp: primary }, { mcp: fallback }).mcp, merged);
});

test("another instance's entry leaves `mcp.servers` alone otherwise", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-section-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const foreign = path.join(root, "foreign");
  fs.mkdirSync(path.join(foreign, "mcp-servers"), { recursive: true });
  fs.writeFileSync(path.join(foreign, "accounts.json"), "[]");
  fs.writeFileSync(path.join(foreign, "mcp-servers/servers.sqlite"), "");
  const values = {
    mcp: {
      old: local(path.join(foreign, "a")),
      servers: { theirs: local(path.join(foreign, "b")), ours: local("/bin/x") },
    },
  };
  assert.deepEqual(withoutForeignEntries(values, path.join(root, "own")).mcp, {
    servers: { ours: local("/bin/x") },
  });
});

test("another instance's entry hides no server of the other layout", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-foreign-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "mcp-servers"));
  fs.writeFileSync(path.join(root, "accounts.json"), "[]");
  fs.writeFileSync(path.join(root, "mcp-servers/servers.sqlite"), "");
  const theirs = local(path.join(root, "a"));
  const ours = local("/bin/x");
  const clean = (mcp, canonical) =>
    withoutForeignEntries({ mcp }, "/own", { mcp: canonical }).mcp;
  assert.deepEqual(clean({ x: theirs }, { servers: { x: ours } }), {
    servers: { x: ours },
  });
  assert.deepEqual(clean({ servers: { x: theirs } }, { x: ours }), {
    x: ours,
    servers: {},
  });
});

test("sections of another type break neither merging nor the list", () => {
  const servers = { a: local("/bin/x") };
  for (const wrong of [null, ["x"], "x", undefined]) {
    assert.deepEqual(mergeMcpSections({ servers }, wrong), { servers });
    assert.deepEqual(mergeMcpSections(wrong, { servers }), { servers });
  }
  assert.deepEqual(mergeShared({ mcp: null, agent: null }, { mcp: { servers } }), {
    mcp: { servers },
    agent: null,
  });
  assert.equal(publicMcp("a", null, "/config", "opencode").command, "");
});

test("adoption reads both formats and refuses a disabled or other timeout entry", () => {
  const remote = { type: "remote", url: "https://mcp.example.test/mcp" };
  const read = (extra) => centralFromNative("opencode", { ...remote, ...extra });
  for (const extra of [
    { enabled: true, timeout: 5000 },
    { timeout: { execution: 5000 } },
  ])
    assert.equal(read(extra).definition.toolTimeoutSec, 5);
  assert.deepEqual(read({ disabled: true }).keys, ["disabled"]);
  assert.deepEqual(read({ enabled: false }).keys, ["enabled"]);
  const timeouts = ({ definition }) => [
    definition.startupTimeoutSec,
    definition.toolTimeoutSec,
  ];
  assert.deepEqual(timeouts(read({ timeout: { startup: 5000 } })), [5, null]);
  assert.deepEqual(
    timeouts(read({ timeout: { startup: 5000, execution: 9000 } })),
    [5, 9],
  );
  // One number of OpenCode 1 is every timeout; a start may not take that long here.
  assert.deepEqual(timeouts(read({ timeout: 60000 })), [60, 60]);
  assert.deepEqual(timeouts(read({ timeout: 900000 })), [null, 900]);
  assert.deepEqual(read({ timeout: { startup: 5000, catalog: 5000 } }).keys, [
    "timeout.catalog",
  ]);
  assert.deepEqual(read({ timeout: { startup: 601000 } }).keys, ["timeout.startup"]);
});

test("`disabled` turns a server off for OpenCode alone, the CLI that reads it", () => {
  const entry = { command: "node", args: ["a.js"], disabled: true };
  const enabled = (tool, value) => publicMcp("a", value, "/config", tool).enabled;
  assert.equal(enabled("opencode", entry), false);
  for (const tool of ["claude", "codex"]) {
    assert.equal(enabled(tool, entry), true, tool);
    assert.equal(enabled(tool, { ...entry, enabled: false }), false, tool);
  }
});
