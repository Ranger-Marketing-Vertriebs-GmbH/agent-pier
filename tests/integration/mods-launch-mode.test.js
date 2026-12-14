import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applicationFixture, fixtureFetch as fetch } from "../helpers/application.js";
import { createModHostApi } from "../../server/features/mods/mod-host-api.js";
import { launchDefaults } from "../../server/features/assistants/coding-sessions/session-options.js";

// A session start a mod asks for: the last launch mode the owner selected, else the
// CLI's default; only the owner's own launches through the dialog's route count.
test("the owner's last launch mode per CLI is remembered and used by mods", async (t) => {
  const { root, application: app, url } = await applicationFixture(t);
  const work = path.join(root, "work");
  fs.mkdirSync(work);
  app.sessions.list = async () => [];
  let created = 0;
  app.sessions.create = async (options) => ({
    id: `s${++created}`,
    ...options,
    status: "running",
  });
  app.accounts.command = () => ({ command: process.execPath, args: [], env: {} });
  app.agentbus.prepare = async ({ launch }) => launch;
  app.memory.project = (id) => ({ id, name: "Shop", cwd: work });
  app.chatDelivery.send = async () => ({ status: "delivered" });
  // What mods and agents ask `launch` for (the owner's route holds its own reference).
  const launches = [];
  const launch = app.launch;
  app.launch = async (body) => {
    launches.push(body);
    return launch(body);
  };
  const record = {
    id: "demo",
    revision: "r1",
    manifest: { id: "demo", name: "Demo", permissions: ["sessions.start"] },
  };
  const hostApi = createModHostApi(app, {
    store: { get: () => record, storageDir: () => path.join(root, "kv") },
  });
  const modStart = async () => {
    await hostApi.handle("demo", "sessions.start", {
      projectId: "p1",
      cli: "claude",
      text: "hi",
    });
    return launches.at(-1).launchMode;
  };
  const ownerLaunch = async (body) =>
    (
      await fetch(url + "/api/sessions", {
        method: "POST",
        headers: { origin: url, "content-type": "application/json" },
        body: JSON.stringify({ accountId: "local-claude", cwd: work, ...body }),
      })
    ).status;

  // Nothing stored yet: the CLI's default.
  assert.equal(app.preferences.lastLaunchMode("claude"), null);
  assert.equal(await modStart(), launchDefaults.launchMode.claude);

  assert.equal(await ownerLaunch({ launchMode: "bypass" }), 201);
  assert.equal(app.preferences.lastLaunchMode("claude"), "bypass");
  assert.equal(await modStart(), "bypass");

  // Launches without an explicit mode, by agents or by mods change nothing.
  assert.equal(await ownerLaunch({}), 201);
  await app.launch({ accountId: "local-claude", cwd: work, launchMode: "default" });
  await hostApi.handle("demo", "sessions.start", {
    projectId: "p1",
    cli: "claude",
    launchMode: "default",
    text: "hi",
  });
  assert.equal(launches.at(-1).launchMode, "default");
  assert.equal(app.preferences.lastLaunchMode("claude"), "bypass");

  // A mode the CLI does not offer is never remembered; the setting is on disk.
  await ownerLaunch({ launchMode: "nonsense" });
  assert.equal(app.preferences.lastLaunchMode("claude"), "bypass");
  const saved = JSON.parse(fs.readFileSync(app.preferences.file, "utf8"));
  assert.deepEqual(saved.lastLaunchModes, { claude: "bypass" });
});

test("a ticket start from the dialog remembers its launch mode; a failed write is only logged", async (t) => {
  const { root, application: app, url } = await applicationFixture(t);
  const work = path.join(root, "work");
  fs.mkdirSync(work);
  const started = [];
  app.tickets.start = async (projectId, body) => {
    started.push(body);
    return body.kind === "session"
      ? { session: { id: "t1", tool: "codex", cwd: work, status: "running" } }
      : { run: { id: "r1" } };
  };
  const ticketStart = async (body) =>
    (
      await fetch(url + "/api/tickets/projects/p1/start", {
        method: "POST",
        headers: { origin: url, "content-type": "application/json" },
        body: JSON.stringify({ source: "s", key: "K-1", ...body }),
      })
    ).status;
  assert.equal(
    await ticketStart({ kind: "session", session: { launchMode: "yolo" } }),
    201,
  );
  assert.equal(app.preferences.lastLaunchMode("codex"), "yolo");
  // Without a session (a run) or without a mode nothing changes.
  await ticketStart({ kind: "run", session: { launchMode: "default" } });
  await ticketStart({ kind: "session", session: {} });
  assert.equal(app.preferences.lastLaunchMode("codex"), "yolo");

  // The remembered mode is advisory: a failed write never fails the launch.
  const errors = [];
  t.mock.method(console, "error", (line) => errors.push(String(line)));
  app.preferences.rememberLaunchMode = () => {
    throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  };
  assert.equal(
    await ticketStart({ kind: "session", session: { launchMode: "default" } }),
    201,
  );
  app.sessions.list = async () => [];
  app.sessions.create = async (options) => ({ id: "s9", ...options, status: "running" });
  app.accounts.command = () => ({ command: process.execPath, args: [], env: {} });
  app.agentbus.prepare = async ({ launch }) => launch;
  const launched = await fetch(url + "/api/sessions", {
    method: "POST",
    headers: { origin: url, "content-type": "application/json" },
    body: JSON.stringify({ accountId: "local-codex", cwd: work, launchMode: "default" }),
  });
  assert.equal(launched.status, 201);
  assert.equal(errors.filter((line) => /ENOSPC/.test(line)).length, 2);
});
