import test from "node:test";
import assert from "node:assert/strict";
import { busFixture, hostRegister, requestBus } from "../helpers/agentbus-broker.js";

// Codex runs its SessionStart hook with the first prompt, so a session that was
// started or resumed and then left waiting has not registered itself. The host
// registers it from the session's native binding when another peer looks for it.

const text = (response) => {
  assert.equal(response.error, undefined, JSON.stringify(response));
  return response.result.content[0].text;
};
const call = (session, name, args = {}, native) =>
  requestBus(session.launch.env, "tools/call", {
    name,
    arguments: args,
    ...(native ? { _meta: { "ai.opencode/sessionID": native } } : {}),
  });

async function fixture(t) {
  const f = await busFixture(t);
  const caller = await f.prepare("caller", "claude");
  hostRegister(f, caller, "native-caller");
  const idle = await f.prepare("idle01", "codex");
  const resolved = [];
  f.bus.bindings = {
    resolve: async (session, options) => {
      resolved.push([session.id, options]);
      return f.binding?.(session) ?? null;
    },
  };
  return { f, caller, idle, resolved };
}

test("an idle Codex session is registered by the host when a peer lists peers", async (t) => {
  const { f, caller, idle, resolved } = await fixture(t);
  f.binding = (session) =>
    session.id === "idle01"
      ? { id: "thread-idle", source: "native-process", pid: idle.native.pid }
      : null;
  const listing = text(await call(caller, "peers_list"));
  assert.match(listing, /1 peer\(s\) reachable/);
  assert.match(listing, /- codex:project-idle01 {2}cwd=.*\(key codex-idle01\)/);
  assert.doesNotMatch(listing, /not joined/);
  assert.deepEqual(resolved, [["idle01", { forInput: true }]]);

  const overview = await f.bus.list();
  assert.equal(
    overview.projects[0].sessions.find((session) => session.id === "idle01").registered,
    true,
  );

  const sent = await call(caller, "peer_send", { to: "codex-idle01", text: "Hello" });
  assert.match(text(sent), /^Sent to project-idle01/);
  await f.bus.broker.drainWakes();
  const h = f.bus.broker.access.record("idle01").h;
  assert.equal(f.bus.queue(h).summary("codex-idle01").count, 1);
});

test("a running session the host cannot bind is named as not joined yet", async (t) => {
  const { caller } = await fixture(t);
  const listing = text(await call(caller, "peers_list"));
  assert.match(listing, /^No other AgentBus peers are reachable\./);
  assert.match(
    listing,
    /1 other session\(s\) in this project are running but have not joined AgentBus yet and cannot receive messages:\n- codex:project-idle01\n/,
  );
  assert.match(listing, /next prompt/);
  const refused = await call(caller, "peer_send", { to: "codex-idle01", text: "Hello" });
  assert.equal(JSON.parse(text(refused)).code, "UNKNOWN_PEER");
});

test("a binding without a verified process registers nothing", async (t) => {
  const { f, caller } = await fixture(t);
  f.binding = () => ({ id: "thread-idle", updatedAt: new Date().toISOString() });
  assert.match(text(await call(caller, "peers_list")), /^No other AgentBus peers/);
});

test("a process that ended while it was resolved registers nothing", async (t) => {
  const { f, caller, idle } = await fixture(t);
  f.binding = async () => {
    idle.native.kill();
    await idle.native.done;
    return { id: "thread-idle", source: "native-process", pid: idle.native.pid };
  };
  assert.match(text(await call(caller, "peers_list")), /^No other AgentBus peers/);
});

test("a stopped session is neither registered nor named", async (t) => {
  const { f, caller, idle, resolved } = await fixture(t);
  f.rows.get("idle01").status = "stopped";
  f.binding = () => ({ id: "thread-idle", pid: idle.native.pid });
  assert.equal(
    text(await call(caller, "peers_list")),
    "No other AgentBus peers are reachable.",
  );
  assert.deepEqual(resolved, []);
});

test("a failed lookup is not repeated for every call, and reading the inbox starts none", async (t) => {
  const { caller, resolved } = await fixture(t);
  await call(caller, "inbox_read");
  assert.equal(resolved.length, 0);
  await call(caller, "peers_list");
  await call(caller, "peers_list");
  assert.equal(resolved.length, 1);
});

test("a slow lookup does not hold the caller and registers the session afterwards", async (t) => {
  const { f, caller, idle } = await fixture(t);
  f.bus.broker.hostRegistration.wait = 20;
  let release;
  const held = new Promise((resolve) => (release = resolve));
  f.binding = async () => {
    await held;
    return { id: "thread-idle", source: "native-process", pid: idle.native.pid };
  };
  assert.match(text(await call(caller, "peers_list")), /have not joined AgentBus yet/);
  release();
  await f.bus.broker.hostRegistration.drain();
  assert.match(text(await call(caller, "peers_list")), /1 peer\(s\) reachable/);
});

test("a hook that proves another process replaces the host's registration", async (t) => {
  const { f, caller, idle } = await fixture(t);
  f.binding = () => ({
    id: "thread-idle",
    source: "native-process",
    pid: idle.native.pid,
  });
  assert.match(text(await call(caller, "peers_list")), /1 peer\(s\) reachable/);
  const broker = f.bus.broker;
  const ctx = broker.access.record("idle01");
  broker.hostRegistration.yield(ctx, idle.native.pid);
  assert.match(text(await call(caller, "peers_list")), /1 peer\(s\) reachable/);
  broker.hostRegistration.yield(ctx, caller.native.pid);
  f.binding = () => null;
  broker.hostRegistration.attempts.clear();
  assert.match(text(await call(caller, "peers_list")), /have not joined AgentBus yet/);
});

// OpenCode has no AgentBus hook: the host registers its sessions, the calling one
// included, as the conversation and server process the launch reported.
async function openCodeFixture(t) {
  const f = await busFixture(t);
  const caller = await f.prepare("caller", "claude");
  hostRegister(f, caller, "native-caller");
  const idle = await f.prepare("oc-idle1", "opencode");
  f.natives.set(idle.id, "ses_first");
  return { f, caller, idle, h: f.bus.broker.access.record(idle.id).h };
}
const overviewRow = async (f, id) =>
  (await f.bus.list()).projects[0].sessions.find((session) => session.id === id);

test("an idle OpenCode session is listed and takes a message", async (t) => {
  const { f, caller, idle, h } = await openCodeFixture(t);
  assert.equal((await overviewRow(f, idle.id)).registered, true);
  const listing = text(await call(caller, "peers_list"));
  assert.match(listing, /^1 peer\(s\) reachable/);
  const key = "opencode-oc-idle1--ses_first";
  assert.match(listing, new RegExp(`- opencode:project-\\S+ {2}cwd=.*\\(key ${key}\\)`));
  assert.match(
    text(await call(caller, "peer_send", { to: key, text: "Hello" })),
    /^Sent/,
  );
  assert.equal(f.bus.queue(h).summary(key).count, 1);
  // Its own calls need no earlier registration either.
  const read = text(await call(idle, "inbox_read", {}, "ses_first"));
  assert.match(read, /Hello/);
});

test("an OpenCode session without a connection is named as not reachable", async (t) => {
  const { f, caller, idle } = await openCodeFixture(t);
  assert.match(text(await call(caller, "peers_list")), /^1 peer\(s\) reachable/);
  f.offline.add(idle.id);
  const listing = text(await call(caller, "peers_list"));
  assert.match(listing, /^No other AgentBus peers are reachable\./);
  assert.match(
    listing,
    /1 other session\(s\) in this project are running but not reachable right now and cannot receive messages:\n- opencode:project-\S+\n/,
  );
  assert.doesNotMatch(listing, /next prompt/);
  const refused = await call(caller, "peer_send", {
    to: "opencode-oc-idle1--ses_first",
    text: "Hello",
  });
  const error = JSON.parse(text(refused));
  assert.equal(error.code, "UNKNOWN_PEER");
  assert.match(error.message, /^No reachable peer matches/);
  assert.deepEqual(f.prompts, []);
  const row = await overviewRow(f, idle.id);
  assert.equal(row.registered, false);
  assert.equal(row.reasonKey, "agentbus.serverConnectionPending");
});

test("an OpenCode peer follows the conversation its terminal shows", async (t) => {
  const { f, caller, idle, h } = await openCodeFixture(t);
  const first = "opencode-oc-idle1--ses_first",
    second = "opencode-oc-idle1--ses_second";
  text(await call(caller, "peer_send", { to: first, text: "For the first" }));
  f.natives.set(idle.id, "ses_second");
  const listing = text(await call(caller, "peers_list"));
  assert.match(listing, /^1 peer\(s\) reachable/);
  assert.ok(listing.includes(second) && !listing.includes(first));
  assert.match(text(await call(idle, "inbox_read", {}, "ses_second")), /^No new/);
  assert.equal(f.bus.queue(h).summary(first).count, 1);
  f.natives.set(idle.id, "ses_first");
  assert.match(text(await call(idle, "inbox_read", {}, "ses_first")), /For the first/);
});

test("an OpenCode subagent does not act as the session's conversation", async (t) => {
  const { f, idle } = await openCodeFixture(t);
  text(await call(idle, "peers_list", {}, "ses_first"));
  const error = JSON.parse(text(await call(idle, "peers_list", {}, "ses_child")));
  assert.equal(error.code, "NOT_REGISTERED");
  assert.match(error.message, /not to a subagent/);
  // A call that names no conversation, or names it wrongly, proves nothing.
  for (const _meta of [undefined, {}, { "ai.opencode/sessionID": 7 }]) {
    const response = await requestBus(idle.launch.env, "tools/call", {
      name: "inbox_read",
      ...(_meta ? { _meta } : {}),
    });
    assert.equal(JSON.parse(text(response)).code, "NOT_REGISTERED");
  }
  assert.equal((await overviewRow(f, idle.id)).registered, true);
});

test("a headless OpenCode turn uses AgentBus but is no reachable peer", async (t) => {
  const { f, caller } = await openCodeFixture(t);
  const turn = await f.prepare("oc-turn1", "opencode");
  f.rows.get(turn.id).pipeline = { headless: true };
  const listing = text(await call(turn, "peers_list", {}, "ses_turn"));
  assert.match(listing, /^2 peer\(s\) reachable/);
  const sent = await call(turn, "peer_send", { to: "claude-caller", text: "Done" });
  assert.match(text(sent), /^Sent/);
  assert.doesNotMatch(
    text(await call(caller, "peers_list")).split("not reachable right now")[0],
    /oc-turn1/,
  );
});
