import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import {
  assistantRuntimeUpdateRoutes,
  maintenanceGate,
} from "../../server/http/routes/assistant-runtime-updates.js";

test("runtime update routes require owner auth, reject runtime inputs, and sanitize errors", async (t) => {
  const app = express();
  const calls = [];
  const assistants = { maintenance: false };
  let recoveryRequired = false;
  app.use(express.json());
  app.use((req, res, next) =>
    req.headers.authorization === "Bearer owner" ? next() : res.sendStatus(401),
  );
  app.use(
    assistantRuntimeUpdateRoutes({
      assistants,
      assistantUpdates: {
        status: () => ({
          phase: "staged",
          currentVersion: "old",
          targetVersion: "new",
          recoveryRequired,
        }),
        stage: async () => {
          calls.push("stage");
          return { phase: "staged" };
        },
        activate: async () => {
          throw Error("private token /host/state");
        },
        recover: async () => {
          calls.push("recover");
          if (recoveryRequired) return {};
          throw Object.assign(Error("private blocker"), { status: 409 });
        },
      },
    }),
  );
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}/assistant-runtime/updates`;
  assert.equal((await fetch(url)).status, 401);
  const headers = { authorization: "Bearer owner", "content-type": "application/json" };
  const status = await fetch(url, { headers });
  assert.equal(status.status, 200);
  assert.equal(status.headers.get("cache-control"), "no-store");
  assert.equal((await status.json()).targetVersion, "new");
  for (const body of ['{"version":"arbitrary"}', "[]", "null"]) {
    assert.equal(
      (await fetch(`${url}/stage`, { method: "POST", headers, body })).status,
      400,
    );
  }
  assert.equal(
    (await fetch(`${url}/stage`, { method: "POST", headers, body: "{}" })).status,
    200,
  );
  assert.deepEqual(calls, ["stage"]);
  const failed = await fetch(`${url}/activate`, { method: "POST", headers, body: "{}" });
  assert.equal(failed.status, 503);
  assert.equal((await failed.text()).includes("private"), false);
  assert.equal(
    (await fetch(`${url}/recover`, { method: "POST", headers, body: "{}" })).status,
    409,
  );
  assistants.maintenance = true;
  for (const action of ["stage", "activate", "recover"])
    assert.equal(
      (await fetch(`${url}/${action}`, { method: "POST", headers, body: "{}" })).status,
      409,
    );
  assert.deepEqual(calls, ["stage", "recover"]);
  recoveryRequired = true;
  assert.equal(
    (await fetch(`${url}/recover`, { method: "POST", headers, body: "{}" })).status,
    200,
  );
});

test("an activation refused before any change names its reason, not a running request", async (t) => {
  const app = express();
  let failure;
  app.use(express.json());
  app.use(
    assistantRuntimeUpdateRoutes({
      assistants: { maintenance: false },
      assistantUpdates: {
        status: () => ({ recoveryRequired: false }),
        activate: async () => {
          throw failure;
        },
      },
    }),
  );
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message, key: error.key }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}/assistant-runtime/updates/activate`;
  const headers = { "content-type": "application/json" };
  for (const [code, status, key] of [
    ["UPDATE_BLOCKED", 409, "updateBlocked"],
    ["UPDATE_CONFIG_BUSY", 503, "configBusy"],
    ["UPDATE_PREPARE_FAILED", 503, "updatePrepareFailed"],
    // A failed activation that rolled back cleanly: the previous runtime is active
    // again and the owner may retry, so not "unavailable" (AGENTPIER-491).
    ["UPDATE_ROLLED_BACK", 409, "updateRolledBack"],
    ["UPDATE_MIGRATION_FAILED", 409, "updateRolledBack"],
    ["UPDATE_BUSY", 409, "active"],
    // Committed, but admission could not resume: says so, not "check the settings".
    ["UPDATE_RESUME_REQUIRED", 503, "updateRecoveryPending"],
  ]) {
    failure = Object.assign(Error(code), {
      code,
      status: { UPDATE_BUSY: 409, UPDATE_MIGRATION_FAILED: 500 }[code] || 503,
    });
    const response = await fetch(url, { method: "POST", headers, body: "{}" });
    assert.equal(response.status, status);
    assert.equal((await response.json()).key, key);
  }
});

test("pause agents and update takes exactly the confirmed items, and the preview only reads", async (t) => {
  const app = express();
  const activations = [];
  const preview = [{ id: "chat_turn:a", revision: "r1", kind: "chat_turn" }];
  app.use(express.json());
  app.use(
    assistantRuntimeUpdateRoutes({
      assistants: { maintenance: false },
      assistantUpdates: {
        status: () => ({ recoveryRequired: false }),
        blockerPreview: async () => preview,
        activate: async (options) => {
          activations.push(options);
          return { phase: "complete" };
        },
      },
    }),
  );
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({}));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}/assistant-runtime/updates`;
  const headers = { "content-type": "application/json" };
  const read = await fetch(`${url}/blockers`);
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("cache-control"), "no-store");
  assert.deepEqual(await read.json(), { items: preview });
  const item = { id: "chat_turn:a", revision: "r1" };
  for (const body of [
    { resolveBlockers: false, items: [item] },
    { resolveBlockers: true },
    { resolveBlockers: true, items: [item], extra: 1 },
    { resolveBlockers: true, items: [{ ...item, more: 1 }] },
    { resolveBlockers: true, items: [{ id: "", revision: "r1" }] },
    { resolveBlockers: true, items: [{ id: "x".repeat(301), revision: "r1" }] },
    { resolveBlockers: true, items: Array(501).fill(item) },
  ]) {
    const response = await fetch(`${url}/activate`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 80));
  }
  // Only an activation takes a resolution.
  const staged = await fetch(`${url}/stage`, {
    method: "POST",
    headers,
    body: JSON.stringify({ resolveBlockers: true, items: [item] }),
  });
  assert.equal(staged.status, 400);
  const response = await fetch(`${url}/activate`, {
    method: "POST",
    headers,
    body: JSON.stringify({ resolveBlockers: true, items: [item] }),
  });
  assert.equal(response.status, 200);
  assert.equal(
    (await fetch(`${url}/activate`, { method: "POST", headers, body: "{}" })).status,
    200,
  );
  assert.deepEqual(activations, [{ resolveBlockers: true, items: [item] }, undefined]);
});

test("a request refused while an update awaits recovery names the recovery, not a running request", async (t) => {
  const app = express();
  const assistants = { maintenance: true };
  let status = { recoveryRequired: true, busy: false };
  app.use(express.json());
  app.use(maintenanceGate({ assistants, assistantUpdates: { status: () => status } }));
  app.all(/.*/, (_req, res) => res.json({ ok: true }));
  app.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message, key: error.key }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route) =>
    fetch(base + route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  const send = "/assistants/a1/conversations/c1/messages";
  const refused = await post(send);
  assert.equal(refused.status, 409);
  const body = await refused.json();
  assert.equal(body.key, "updateRecoveryPending");
  assert.match(body.error, /OpenClaw-Updates/);
  // Reads, the update actions and "Restart now" still pass.
  assert.equal((await fetch(base + send)).status, 200);
  assert.equal((await post("/assistant-runtime/updates/recover")).status, 200);
  assert.equal((await post("/assistant-runtime/pending-restart")).status, 200);
  // An update or a recovery under way, or another maintenance: as before.
  status = { recoveryRequired: true, busy: true };
  assert.equal((await (await post(send)).json()).key, "active");
  status = { recoveryRequired: false, busy: false };
  assert.equal((await (await post(send)).json()).key, "active");
  assistants.maintenance = false;
  assert.equal((await post(send)).status, 200);
});
