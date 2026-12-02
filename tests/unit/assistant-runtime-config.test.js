import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { prepareRuntimeConfig } from "../../server/features/assistants/runtimes/openclaw/runtime-config.js";
import { readJSON, writePrivate } from "../../server/lib/storage.js";

test("the Gateway keeps its host terminal and Control UI off, also against an existing configuration", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const paths = runtimePaths(dir);
  prepareRuntimeConfig(paths, 1234);
  let config = readJSON(paths.config);
  // OpenClaw opens a host shell for admin clients unless the terminal is disabled.
  assert.equal(config.gateway.terminal.enabled, false);
  assert.equal(config.gateway.controlUi.enabled, false);
  writePrivate(paths.config, {
    ...config,
    gateway: {
      ...config.gateway,
      terminal: { enabled: true },
      controlUi: { enabled: true },
    },
  });
  prepareRuntimeConfig(paths, 1234);
  config = readJSON(paths.config);
  assert.equal(config.gateway.terminal.enabled, false);
  assert.equal(config.gateway.controlUi.enabled, false);
});

test("the retired heartbeat key is gone from the defaults and every agent", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const paths = runtimePaths(dir);
  prepareRuntimeConfig(paths, 1234);
  let config = readJSON(paths.config);
  // A configuration a release that still ran 2026.11.3 compiled.
  config.agents.defaults.heartbeat = { every: "0m" };
  config.agents.entries.main = { ...config.agents.entries.main, heartbeat: {} };
  writePrivate(paths.config, config);
  // 2026.11.6 and later refuse to start with the key, on the defaults or an agent.
  prepareRuntimeConfig(paths, 1234);
  config = readJSON(paths.config);
  assert.equal("heartbeat" in config.agents.defaults, false);
  assert.equal(config.agents.entries.main.heartbeat, undefined);
});

// 2026.11.13 turned cold transcript storage on by default: it moves inactive
// transcripts into files the chat purge does not know.
test("cold transcript storage stays off on every start", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const paths = runtimePaths(dir);
  prepareRuntimeConfig(paths, 1234);
  let config = readJSON(paths.config);
  // A stored or hand-edited configuration that switched them on.
  config.session.maintenance.coldStorage = { enabled: true, afterDays: 1 };
  writePrivate(paths.config, config);
  prepareRuntimeConfig(paths, 1234);
  config = readJSON(paths.config);
  assert.deepEqual(config.session.maintenance.coldStorage, { enabled: false });
  assert.equal(config.session.maintenance.archiveDashboardAfter, false);
});
