import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { busFixture, requestBus } from "../helpers/agentbus-broker.js";

async function registered(f, id, tool = "opencode", cwd = f.cwd) {
  const result = await f.prepare(id, tool, cwd);
  assert.ok(result.launch.env.AGENTPIER_AGENTBUS_CAPABILITY_FILE);
  f.natives.set(id, `native-${id}`);
  return result;
}
const call = (session, name, args = {}) =>
  requestBus(session.launch.env, "tools/call", {
    name,
    arguments: args,
    _meta: { "ai.opencode/sessionID": `native-${session.id}` },
  });
const text = (response) => {
  assert.equal(response.error, undefined);
  assert.notEqual(response.result.isError, true, JSON.stringify(response));
  return response.result.content[0].text;
};

test("broker owns project messages, explicit reads, and scoped OpenCode notices", async (t) => {
  const f = await busFixture(t);
  const a = await registered(f, "sender"),
    b = await registered(f, "receiver");
  assert.equal(a.launch.env.AGENTBUS_HOME, undefined);
  assert.equal(a.launch.env.AGENTBUS_SOCKET_DIR, undefined);
  const listing = text(await call(a, "peers_list"));
  const key = listing.match(/\(key ([^)]+)\)/)[1];
  assert.match(
    text(await call(a, "peer_send", { to: key, text: "Synthetic message" })),
    /^Sent to /,
  );
  await f.bus.broker.drainWakes();
  assert.equal(f.prompts.length, 1);
  const [{ params, ...wake }] = f.prompts;
  assert.deepEqual(wake, { id: "receiver", name: "session.prompt" });
  assert.equal(params.sessionID, "native-receiver");
  assert.equal(params.delivery, "queue");
  assert.match(params.id, /^msg_[a-f0-9]{26}$/);
  assert.match(params.text, /^agentbus: 1 new message\(s\) from /);
  assert.doesNotMatch(JSON.stringify(params), /Synthetic message/);
  assert.match(text(await call(b, "inbox_read")), /Synthetic message/);
  assert.match(text(await call(b, "inbox_read")), /^No new messages/);
  const other = path.join(f.root, "other");
  fs.mkdirSync(other);
  const foreign = await registered(f, "foreign", "opencode", other);
  assert.doesNotMatch(text(await call(foreign, "peers_list")), /receiver/);
  assert.equal(
    (await call(foreign, "peer_send", { to: key, text: "Forbidden" })).result.isError,
    true,
  );
});

test("forged credentials and foreign process registration fail closed", async (t) => {
  const f = await busFixture(t);
  const a = await f.prepare("one", "claude"),
    b = await f.prepare("two", "claude");
  assert.ok(a.launch.env.AGENTPIER_AGENTBUS_CAPABILITY_FILE);
  const response = await requestBus(a.launch.env, "agentbus/hook", {
    event: "SessionStart",
    nativeSessionId: "fake",
    pid: b.native.pid,
  });
  assert.ok(response.error);
  const credential = JSON.parse(
    fs.readFileSync(a.launch.env.AGENTPIER_AGENTBUS_CAPABILITY_FILE),
  );
  assert.ok(
    (
      await requestBus(
        a.launch.env,
        "tools/list",
        {},
        { ...credential, token: "0".repeat(64) },
      )
    ).error,
  );
  assert.ok(
    (
      await requestBus(
        a.launch.env,
        "tools/list",
        {},
        { ...credential, sessionId: "two" },
      )
    ).error,
  );
});

test("broker restart preserves credentials, registrations and unread messages", async (t) => {
  const f = await busFixture(t),
    a = await registered(f, "restart-a"),
    b = await registered(f, "restart-b");
  const key = text(await call(a, "peers_list")).match(/\(key ([^)]+)\)/)[1];
  text(await call(a, "peer_send", { to: key, text: "Before restart" }));
  const socket = a.launch.env.AGENTPIER_AGENTBUS_SOCKET;
  await f.bus.close();
  const { AgentBus } = await import("../../server/features/agentbus/agent-bus.js");
  f.bus = new AgentBus(f);
  await f.bus.ready;
  assert.equal(f.bus.broker.transport.socketPath, socket);
  assert.match(text(await call(b, "inbox_read")), /Before restart/);
  assert.match(text(await call(b, "inbox_read")), /^No new messages/);
});

test("revocation rejects old credentials and retains history", async (t) => {
  const f = await busFixture(t),
    a = await registered(f, "revoke-a"),
    b = await registered(f, "revoke-b");
  const key = text(await call(a, "peers_list")).match(/\(key ([^)]+)\)/)[1];
  text(await call(a, "peer_send", { to: key, text: "Keep history" }));
  const credential = JSON.parse(
    fs.readFileSync(b.launch.env.AGENTPIER_AGENTBUS_CAPABILITY_FILE),
  );
  f.bus.revoke(b.id);
  f.rows.get(b.id).status = "stopped";
  assert.ok((await requestBus(b.launch.env, "tools/list", {}, credential)).error);
  assert.doesNotMatch(text(await call(a, "peers_list")), /revoke-b/);
  assert.equal(
    (await f.bus.messages(a.launch.agentbus.projectId)).items[0].text,
    "Keep history",
  );
});

test("inbox batching does not acknowledge messages beyond the response budget", async (t) => {
  const f = await busFixture(t),
    a = await registered(f, "batch-a"),
    b = await registered(f, "batch-b");
  // This test covers inbox batching with a burst beyond the per-peer send budget.
  f.bus.broker.sendBudget = {
    senderPerMinute: 100,
    pairPerTenMinutes: 100,
    replyDepth: 12,
  };
  const key = text(await call(a, "peers_list")).match(/\(key ([^)]+)\)/)[1];
  for (let i = 0; i < 11; i++) {
    text(
      await (
        await import("../../server/features/agentbus/agentbus-client.js")
      ).agentbusClient(a.launch.env)({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "peer_send",
          arguments: {
            to: key,
            text: `message-${i}:` + "x".repeat(15000),
          },
          ...a.caller,
        },
      }),
    );
  }
  const first = text(await call(b, "inbox_read"));
  assert.equal((first.match(/<agentbus-message /g) || []).length, 8);
  assert.match(first, /More messages may be waiting/);
  const second = text(await call(b, "inbox_read"));
  assert.equal((second.match(/<agentbus-message /g) || []).length, 3);
  assert.doesNotMatch(second, /message-0:/);
  assert.match(text(await call(b, "inbox_read")), /No new messages/);
});

test("replacement rotates capability and stale async registration cannot restore access", async (t) => {
  const f = await busFixture(t),
    a = await registered(f, "rotate");
  const old = JSON.parse(
    fs.readFileSync(a.launch.env.AGENTPIER_AGENTBUS_CAPABILITY_FILE),
  );
  const row = f.rows.get(a.id),
    account = f.accounts.get(row.accountId);
  const launch = await f.bus.prepare({
    id: a.id,
    account,
    cwd: f.cwd,
    replace: true,
    launch: { command: process.execPath, env: { HOME: f.home } },
  });
  assert.ok((await requestBus(launch.env, "tools/list", {}, old)).error);
  assert.equal((await requestBus(launch.env, "tools/list")).error, undefined);
  row.agentbus = launch.agentbus;
  const { h } = f.bus.broker.access.record(a.id);
  let unblock, entered;
  const ready = new Promise((resolve) => (entered = resolve)),
    gate = new Promise((resolve) => (unblock = resolve));
  const get = f.sessions.get;
  // The last lookup before the peer is written.
  f.sessions.get = async (id) => {
    entered();
    await gate;
    return get(id);
  };
  const registration = f.bus.broker.hostRegistration.refresh([row]);
  await ready;
  f.bus.revoke(a.id);
  unblock();
  await registration;
  const { trustedPeers } =
    await import("../../server/features/agentbus/agentbus-runtime.js");
  assert.deepEqual(trustedPeers(h), []);
});

test("cancelled reads and concurrent unregister do not acknowledge unread messages", async (t) => {
  const f = await busFixture(t),
    a = await registered(f, "race-a"),
    b = await registered(f, "race-b");
  const key = text(await call(a, "peers_list")).match(/\(key ([^)]+)\)/)[1];
  text(await call(a, "peer_send", { to: key, text: "Still unread" }));
  const credential = JSON.parse(
    fs.readFileSync(b.launch.env.AGENTPIER_AGENTBUS_CAPABILITY_FILE),
  );
  const original = f.sessions.get;
  let entered,
    unblock,
    calls = 0;
  let ready = new Promise((resolve) => (entered = resolve)),
    gate = new Promise((resolve) => (unblock = resolve));
  f.sessions.get = async (id) => {
    if (++calls === 2) {
      entered();
      await gate;
    }
    return original(id);
  };
  const controller = new AbortController();
  const read = f.bus.broker.call(credential, "inbox_read", {}, controller.signal);
  await ready;
  controller.abort();
  unblock();
  await assert.rejects(read, /cancelled/);
  calls = 0;
  ready = new Promise((resolve) => (entered = resolve));
  gate = new Promise((resolve) => (unblock = resolve));
  const stale = f.bus.broker.call(credential, "inbox_read");
  await ready;
  const { unregister } =
    await import("../../server/features/agentbus/agentbus-runtime.js");
  unregister(f.bus.broker.access.record(b.id).h, key);
  unblock();
  await assert.rejects(stale, /no connection to this session/);
  f.sessions.get = original;
  assert.match(text(await call(b, "inbox_read")), /Still unread/);
});

test("AgentBus ignores notifications with expired access and performs no operation", async (t) => {
  const f = await busFixture(t),
    a = await registered(f, "notification");
  const credential = JSON.parse(
    fs.readFileSync(a.launch.env.AGENTPIER_AGENTBUS_CAPABILITY_FILE),
  );
  f.bus.revoke(a.id);
  assert.equal(
    await f.bus.broker.respond(credential, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }),
    null,
  );
  assert.equal(
    await f.bus.broker.respond(credential, {
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "peer_send", arguments: { to: "nobody", text: "Never" } },
    }),
    null,
  );
});

test("every model-facing AgentBus text is English", async (t) => {
  const f = await busFixture(t);
  const a = await registered(f, "english-a"),
    b = await registered(f, "english-b");
  const german = /[äöüß]|Nachricht|Sitzung|erreichbar|Gesendet|nicht /;
  const init = await requestBus(a.launch.env, "initialize", {});
  assert.match(init.result.instructions, /^AgentBus connects this session/);
  const tools = (await requestBus(a.launch.env, "tools/list")).result.tools;
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "inbox_read",
    "peer_send",
    "peers_list",
  ]);
  assert.doesNotMatch(JSON.stringify(tools), german);
  const listing = text(await call(a, "peers_list"));
  assert.match(listing, /^1 peer\(s\) reachable:/);
  const key = listing.match(/\(key ([^)]+)\)/)[1];
  assert.match(text(await call(a, "peer_send", { to: key, text: "Hello" })), /^Sent to /);
  await f.bus.broker.drainWakes();
  await f.bus.broker.openCode.serverUp(b.id);
  const [wake, hint] = f.prompts.map(({ params }) => params.text);
  assert.match(wake, /^agentbus: 1 new message\(s\) from /);
  assert.doesNotMatch(wake, german);
  assert.equal(hint, "AgentBus: 1 unread message(s). Call inbox_read.");
  const read = text(await call(b, "inbox_read"));
  assert.match(read, /^1 new message\(s\)\. Sender details/);
  assert.doesNotMatch(read.split("\n")[0], german);
});

test("the message history names peers by session and clamps a page past the end", async (t) => {
  const f = await busFixture(t);
  const a = await registered(f, "named-a"),
    b = await registered(f, "named-b");
  f.rows.get(a.id).name = "Sender session";
  f.rows.get(b.id).name = "Receiver session";
  const key = text(await call(a, "peers_list")).match(/\(key ([^)]+)\)/)[1];
  text(await call(a, "peer_send", { to: key, text: "Named" }));
  const projectId = a.launch.agentbus.projectId;
  const first = await f.bus.messages(projectId);
  assert.equal(first.items[0].from.name, "Sender session");
  assert.equal(first.items[0].to.name, "Receiver session");
  const past = await f.bus.messages(projectId, { page: 99 });
  assert.equal(past.page, 1);
  assert.equal(past.items.length, 1);
});
