import test from "node:test";
import assert from "node:assert/strict";
import { busFixture, requestBus } from "../helpers/agentbus-broker.js";

// Codex runs its SessionStart hook with the first prompt, so a session that was
// started or resumed and then left waiting has not registered itself. The host
// registers it from the session's native binding when another peer looks for it.

const text = (response) => {
  assert.equal(response.error, undefined, JSON.stringify(response));
  return response.result.content[0].text;
};
const call = (session, name, args = {}) =>
  requestBus(session.launch.env, "tools/call", {
    name,
    arguments: { ...args, __agentpierSession: `native-${session.id}` },
  });

async function fixture(t) {
  const f = await busFixture(t);
  const caller = await f.prepare("caller");
  const registered = await requestBus(caller.launch.env, "agentbus/register", {
    nativeSessionId: "native-caller",
    pid: caller.native.pid,
  });
  assert.equal(registered.error, undefined, JSON.stringify(registered));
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
