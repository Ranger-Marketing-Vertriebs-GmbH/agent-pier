import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { buildModClient } from "../../scripts/build-mod-client.mjs";

// Runs a mod whose hooks are the given source over a real stdio pipe and returns a
// `ask(method, params)` that talks to it as the host does.
async function startMod(t, hooksSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mod-client-hooks-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "agentpier-mod.mjs"), buildModClient());
  fs.writeFileSync(
    path.join(dir, "mod.mjs"),
    `import { connect } from "./agentpier-mod.mjs";\nconnect({ hooks: ${hooksSource} });\n`,
  );
  const child = spawn(process.execPath, ["mod.mjs"], {
    cwd: dir,
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  const waiting = new Map();
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let id = 0;
  return (method, params) =>
    new Promise((resolve) => {
      id += 1;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
}

const session = { id: "s1", cli: "claude", projectId: "p1" };

test("hook.event calls the handler with payload and context and answers {}", async (t) => {
  const ask = await startMod(
    t,
    `{ "run.finished": async (payload, context) => { console.log("seen " + JSON.stringify({ payload, context })); } }`,
  );
  const reply = await ask("hook.event", {
    point: "run.finished",
    version: 1,
    payload: { runId: "r" },
    session,
  });
  assert.deepEqual(reply.result, {});
});

test("the handler receives point, version, session and payload", async (t) => {
  const ask = await startMod(
    t,
    `{ "notification.beforeSend": async (value, context) => ({ ...value, echoed: context }) }`,
  );
  const reply = await ask("hook.filter", {
    point: "notification.beforeSend",
    version: 1,
    value: { title: "x" },
    session,
  });
  assert.deepEqual(reply.result, {
    value: {
      title: "x",
      echoed: { point: "notification.beforeSend", version: 1, session },
    },
  });
});

test("a throwing event handler answers an error and the mod keeps serving", async (t) => {
  const ask = await startMod(
    t,
    `{ "run.finished": async () => { throw new Error("boom"); } }`,
  );
  const failed = await ask("hook.event", {
    point: "run.finished",
    version: 1,
    payload: {},
  });
  assert.match(failed.error.message, /boom/);
  const again = await ask("mod.hello", {});
  assert.deepEqual(again.result, { apiVersion: 1 });
});

test("hook.filter maps object, undefined, false and refuses anything else", async (t) => {
  const ask = await startMod(
    t,
    `{ "notification.beforeSend": async (value) => {
      if (value.mode === "change") return { title: "changed" };
      if (value.mode === "keep") return undefined;
      if (value.mode === "veto") return false;
      if (value.mode === "number") return 5;
      if (value.mode === "null") return null;
      if (value.mode === "true") return true;
      return [];
    } }`,
  );
  const filter = (mode) =>
    ask("hook.filter", {
      point: "notification.beforeSend",
      version: 1,
      value: { mode },
      session: null,
    });
  assert.deepEqual((await filter("change")).result, { value: { title: "changed" } });
  assert.deepEqual((await filter("keep")).result, {});
  assert.deepEqual((await filter("veto")).result, { veto: true });
  for (const mode of ["number", "null", "true", "array"])
    assert.equal((await filter(mode)).error.data.code, "MOD_HOOK_RESULT", mode);
});

test("a point without a handler answers MOD_HOOK_UNKNOWN", async (t) => {
  const ask = await startMod(t, `{ "run.finished": async () => {} }`);
  for (const method of ["hook.event", "hook.filter"]) {
    const reply = await ask(method, {
      point: "session.turnFinished",
      version: 1,
      payload: {},
      value: {},
    });
    assert.equal(reply.error.data.code, "MOD_HOOK_UNKNOWN");
  }
  const inherited = await ask("hook.event", { point: "constructor", version: 1 });
  assert.equal(inherited.error.data.code, "MOD_HOOK_UNKNOWN");
});

test("a hook entry that is not a function answers MOD_HOOK_UNKNOWN, not a crash", async (t) => {
  const ask = await startMod(t, `{ "run.finished": 5, "session.turnFinished": null }`);
  for (const point of ["run.finished", "session.turnFinished"])
    for (const method of ["hook.event", "hook.filter"]) {
      const reply = await ask(method, { point, version: 1, payload: {}, value: {} });
      assert.equal(reply.error.data.code, "MOD_HOOK_UNKNOWN", `${method} ${point}`);
    }
});
