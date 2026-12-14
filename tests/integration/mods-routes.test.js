import test from "node:test";
import assert from "node:assert/strict";
import { modsTopic } from "../../server/features/mods/live-topics.js";
import { setup, until, writeDraft } from "../helpers/mods.js";
import { signedInUser } from "../helpers/users.js";

const timeout = 60000;

async function pending(t) {
  const { f, cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  await mods.submit({ sessionId: "s1", path: "echo" });
  const call = async (path, options) => {
    const response = await f.request(`/api${path}`, options);
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const inbox = async () =>
    (await call("/inbox")).body.items.filter((item) => item.type === "mod");
  return {
    f,
    cwd,
    mods,
    call,
    inbox,
    revision: () => mods.get("echo").pending?.revision,
  };
}

test(
  "the owner takes a mod from pending to deleted over HTTP",
  { timeout },
  async (t) => {
    const { cwd, mods, call, revision } = await pending(t);
    const first = await call("/mods");
    assert.equal(first.status, 200);
    assert.equal(first.body.enabledGlobally, true);
    assert.equal(first.body.mods.length, 1);
    assert.equal(first.body.mods[0].id, "echo");
    assert.equal(first.body.mods[0].pending.revision, revision());
    // Never approved: no installed manifest on the wire, the request carries its own.
    assert.equal(first.body.mods[0].revision, null);
    assert.equal(first.body.mods[0].manifest, null);
    assert.equal(first.body.mods[0].pending.manifest.id, "echo");

    const seen = revision();
    const approved = await call("/mods/echo/approve", {
      method: "POST",
      body: { revision: seen },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.pending, null);
    assert.equal(approved.body.revision, seen);
    assert.equal(approved.body.manifest.id, "echo");
    assert.equal(approved.body.enabled, false);

    const enabled = await call("/mods/echo/enable", { method: "POST" });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.enabled, true);
    await until(() => mods.get("echo").status === "running");

    const patched = await call("/mods/echo", {
      method: "PATCH",
      body: { developmentMode: true, startLimitPerHour: 3 },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.developmentMode, true);
    assert.equal(patched.body.startLimitPerHour, 3);

    const logs = await call("/mods/echo/logs?tail=5");
    assert.equal(logs.status, 200);
    assert.ok(logs.body.lines.length > 0);
    // Each line says when and who: AgentPier or the mod, never read from the text.
    for (const line of logs.body.lines) {
      assert.deepEqual(Object.keys(line).sort(), ["source", "text", "time"]);
      assert.ok(["agentpier", "mod"].includes(line.source));
    }
    assert.ok(logs.body.lines.some((line) => line.source === "agentpier"));

    const disabled = await call("/mods/echo/disable", { method: "POST" });
    assert.equal(disabled.body.enabled, false);
    await until(() => mods.get("echo").status === "stopped");

    // A second revision, approved, gives the first one back through the rollback.
    await call("/mods/echo", { method: "PATCH", body: { developmentMode: false } });
    await writeDraft(cwd, "echo", { version: "B" });
    await mods.submit({ sessionId: "s1", path: "echo" });
    const second = revision();
    assert.notEqual(second, seen);
    await call("/mods/echo/approve", { method: "POST", body: { revision: second } });
    assert.equal(mods.get("echo").revision, second);
    const rolled = await call("/mods/echo/rollback", { method: "POST" });
    assert.equal(rolled.status, 200);
    assert.equal(rolled.body.revision, seen);

    const gone = await call("/mods/echo?deleteData=true", { method: "DELETE" });
    assert.equal(gone.status, 200);
    assert.deepEqual((await call("/mods")).body.mods, []);
    assert.equal((await call("/mods/echo/logs")).status, 404);
  },
);

test("approve refuses a revision the owner did not see", { timeout }, async (t) => {
  const { call, mods } = await pending(t);
  const missing = await call("/mods/echo/approve", { method: "POST", body: {} });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, "MOD_UPDATE_INVALID");
  const stale = await call("/mods/echo/approve", {
    method: "POST",
    body: { revision: "0000000000000000" },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "MOD_PENDING_CHANGED");
  assert.ok(mods.get("echo").pending);
});

test("rollback without a previous revision is refused", { timeout }, async (t) => {
  const { mods, call, revision } = await pending(t);
  const first = revision();
  await call("/mods/echo/approve", { method: "POST", body: { revision: first } });
  const rolled = await call("/mods/echo/rollback", { method: "POST" });
  assert.ok(rolled.status >= 400 && rolled.status < 500);
  assert.equal(mods.get("echo").revision, first);
});

test("unknown ids answer 404", { timeout }, async (t) => {
  const { call } = await pending(t);
  for (const [method, path, body] of [
    ["POST", "/mods/nope/approve", { revision: "0000000000000000" }],
    ["POST", "/mods/nope/reject"],
    ["POST", "/mods/nope/enable"],
    ["POST", "/mods/nope/disable"],
    ["POST", "/mods/nope/rollback"],
    ["PATCH", "/mods/nope", { developmentMode: true }],
    ["DELETE", "/mods/nope"],
    ["GET", "/mods/nope/logs"],
  ]) {
    const answer = await call(path, { method, body });
    assert.equal(answer.status, 404, `${method} ${path}`);
  }
});

test("PATCH validates the settings", { timeout }, async (t) => {
  const { call } = await pending(t);
  for (const body of [
    { startLimitPerHour: 0 },
    { startLimitPerHour: -1 },
    { startLimitPerHour: 61 },
    { enabled: true },
    {},
  ]) {
    const answer = await call("/mods/echo", { method: "PATCH", body });
    assert.equal(answer.status, 400, JSON.stringify(body));
  }
  for (const value of [1, 60]) {
    const answer = await call("/mods/echo", {
      method: "PATCH",
      body: { startLimitPerHour: value },
    });
    assert.equal(answer.status, 200);
  }
  const deleted = await call("/mods/echo?deleteData=maybe", { method: "DELETE" });
  assert.equal(deleted.status, 400);
});

test("a restricted user reaches no mods route", { timeout }, async (t) => {
  const { f } = await pending(t);
  const { cookie } = await signedInUser(f);
  for (const [method, path] of [
    ["GET", "/mods"],
    ["GET", "/mods/echo/logs"],
    ["POST", "/mods/echo/approve"],
    ["POST", "/mods/echo/reject"],
    ["POST", "/mods/echo/enable"],
    ["POST", "/mods/echo/disable"],
    ["POST", "/mods/echo/rollback"],
    ["PATCH", "/mods/echo"],
    ["DELETE", "/mods/echo"],
  ]) {
    const response = await f.request(`/api${path}`, {
      method,
      headers: { cookie },
      body: method === "GET" ? undefined : {},
    });
    assert.ok([403, 404].includes(response.status), `${method} ${path}`);
  }
});

test("a pending request is an inbox item until it is decided", { timeout }, async (t) => {
  const { call, inbox, revision } = await pending(t);
  const [item] = await inbox();
  assert.equal(item.id, `mod:echo:${revision()}`);
  assert.equal(item.link, "/mods/echo");
  assert.equal(item.status, "pending");
  assert.equal(item.revision, revision());
  assert.match(item.title, /echo/i);
  const status = await call(`/inbox/mod/${encodeURIComponent(item.id)}`);
  assert.equal(status.status, 200);
  assert.equal(status.body.state, "pending");

  await call("/mods/echo/reject", { method: "POST" });
  assert.deepEqual(await inbox(), []);
  assert.equal(
    (await call(`/inbox/mod/${encodeURIComponent(item.id)}`)).body.state,
    "gone",
  );
});

test("approving removes the inbox item", { timeout }, async (t) => {
  const { call, inbox, revision } = await pending(t);
  assert.equal((await inbox()).length, 1);
  // Nothing approves without naming the shown revision; the item stays.
  const blind = await call("/mods/echo/approve", { method: "POST", body: {} });
  assert.equal(blind.status, 400);
  assert.equal(blind.body.code, "MOD_UPDATE_INVALID");
  assert.equal((await inbox()).length, 1);
  await call("/mods/echo/approve", { method: "POST", body: { revision: revision() } });
  assert.deepEqual(await inbox(), []);
});

test("the live topic reads what GET /api/mods answers", { timeout }, async (t) => {
  const { f, call } = await pending(t);
  const read = modsTopic(f.application).read();
  assert.deepEqual(JSON.parse(JSON.stringify(read)), (await call("/mods")).body);
});

test(
  "the list route and the topic carry tools as name and description only",
  { timeout },
  async (t) => {
    const { f, call, mods } = await pending(t);
    const listed = (await call("/mods")).body.mods[0];
    assert.deepEqual(listed.pending.manifest.tools, [
      { name: "say", description: "Says something" },
    ]);
    assert.equal(listed.manifest, null);
    const topic = modsTopic(f.application).read();
    assert.ok(!JSON.stringify(topic).includes("inputSchema"));
    await mods.approve("echo", { revision: mods.get("echo").pending.revision });
    const active = (await call("/mods")).body.mods[0];
    assert.deepEqual(active.manifest.tools, [
      { name: "say", description: "Says something" },
    ]);
  },
);
