import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { EventEmitter } from "node:events";
import {
  busFixture,
  hostRegister,
  provisionLaunch,
  requestBus,
} from "../helpers/agentbus-broker.js";
import {
  trustedPeers,
  unregister,
} from "../../server/features/agentbus/agentbus-runtime.js";

// These records are provisioned by the trusted host fixture. The synthetic native
// process never handles CLI arguments; a disposable executable records queue wakes.

test(
  "Codex wake cannot switch native targets while awaiting binding proof",
  { timeout: 10000 },
  async (t) => {
    const f = await busFixture(t);
    const sender = await f.prepare("wake-sender", "claude");
    const recipient = await f.prepare("wake-recipient", "codex");
    hostRegister(f, sender, "native-sender");
    const target = hostRegister(f, recipient, "native-before");
    const ctx = f.bus.broker.access.record(recipient.id);
    const output = path.join(f.root, "queue-wakes.jsonl");
    const command = path.join(f.root, "record-wake");
    fs.writeFileSync(
      command,
      `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`,
      { mode: 0o700 },
    );
    provisionLaunch(f, recipient.id, { command });
    const send = async (text) => {
      const response = await requestBus(sender.launch.env, "tools/call", {
        name: "peer_send",
        arguments: { to: target.key, text },
      });
      assert.equal(response.error, undefined);
      assert.notEqual(response.result.isError, true);
      return response.result.content[0].text;
    };
    const wakes = () =>
      fs.readFileSync(output, "utf8").trim().split("\n").map(JSON.parse);
    f.bus.bindings = {
      async resolve(session, options) {
        assert.equal(session.id, recipient.id);
        assert.equal(options.forInput, true);
        return { id: "native-before", source: "native-process" };
      },
    };
    assert.match(await send("Before replacement"), /stored durably/);
    await f.bus.broker.drainWakes();
    assert.deepEqual(wakes()[0].slice(0, 3), ["queue", "--thread", "native-before"]);

    await requestBus(recipient.launch.env, "tools/call", {
      name: "inbox_read",
      arguments: {},
    });
    let enter, release;
    const entered = new Promise((resolve) => {
      enter = resolve;
    });
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    t.after(() => release());
    f.bus.bindings.resolve = async () => {
      enter();
      await gate;
      return { id: "native-before", source: "native-process" };
    };
    const pending = send("During replacement");
    await entered;
    hostRegister(f, recipient, "native-after");
    release();
    assert.match(await pending, /stored durably/);
    await f.bus.broker.drainWakes();
    assert.equal(
      wakes().length,
      1,
      "An old native proof must not wake the new native identity",
    );
    assert.equal(
      f.bus.queue(ctx.h).summary(target.key).count,
      1,
      "The durable message survives a refused advisory wake",
    );

    f.bus.bindings.resolve = async () => ({
      id: "native-after",
      source: "native-process",
    });
    assert.match(await send("After fresh proof"), /stored durably/);
    await f.bus.broker.drainWakes();
    assert.deepEqual(wakes()[1].slice(0, 3), ["queue", "--thread", "native-after"]);
  },
);

test("revoking a recipient during deferred proof preserves delivery but prevents wake", async (t) => {
  const f = await busFixture(t);
  const sender = await f.prepare("revoke-wake-sender", "claude");
  const recipient = await f.prepare("revoke-wake-recipient", "codex");
  hostRegister(f, sender, "native-sender");
  const target = hostRegister(f, recipient, "native-recipient");
  const ctx = f.bus.broker.access.record(recipient.id);
  const output = path.join(f.root, "revoked-wakes");
  const command = path.join(f.root, "record-revoked-wake");
  fs.writeFileSync(
    command,
    `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(output)}, 'unexpected');\n`,
    { mode: 0o700 },
  );
  provisionLaunch(f, recipient.id, { command });
  let enter, release;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  f.bus.bindings = {
    async resolve() {
      enter();
      await gate;
      return { id: "native-recipient" };
    },
  };
  try {
    const response = await requestBus(sender.launch.env, "tools/call", {
      name: "peer_send",
      arguments: {
        to: target.key,
        text: "Before revoke",
      },
    });
    assert.notEqual(response.result.isError, true);
    await entered;
    f.bus.broker.revoke(recipient.id);
    release();
    await f.bus.broker.drainWakes();
    assert.equal(fs.existsSync(output), false);
    assert.equal(f.bus.queue(ctx.h).summary(target.key).count, 1);
  } finally {
    release();
  }
});

test("broker close cancels a pending Claude socket connection and prevents late delivery", async (t) => {
  const f = await busFixture(t);
  const sender = await f.prepare("socket-sender", "claude");
  const recipient = await f.prepare("socket-recipient", "claude");
  hostRegister(f, sender, "native-sender");
  const target = hostRegister(f, recipient, "native-recipient");
  const ctx = f.bus.broker.access.record(recipient.id);
  const directory = ctx.launch.claudeSessionsDir;
  fs.mkdirSync(directory, { recursive: true });
  const socketPath = path.join(f.root, "pending-claude.sock");
  fs.writeFileSync(
    path.join(directory, "fixture.json"),
    JSON.stringify({
      sessionId: "native-recipient",
      pid: recipient.native.pid,
      messagingSocketPath: socketPath,
    }),
  );
  fs.writeFileSync(
    path.join(directory, `${recipient.native.pid}.fixture.key`),
    JSON.stringify({ peerToken: "fixture-secret" }),
  );
  const socket = new EventEmitter();
  socket.destroyed = false;
  let writes = 0,
    enter;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  socket.write = () => {
    writes++;
  };
  socket.end = () => {};
  socket.destroy = () => {
    socket.destroyed = true;
    queueMicrotask(() => socket.emit("close"));
  };
  const connect = net.createConnection;
  t.mock.method(net, "createConnection", (address, ...args) => {
    if (address !== socketPath) return connect(address, ...args);
    enter();
    return socket;
  });
  const credential = JSON.parse(
    fs.readFileSync(sender.launch.env.AGENTPIER_AGENTBUS_CAPABILITY_FILE),
  );
  assert.match(
    await f.bus.broker.call(credential, "peer_send", {
      to: target.key,
      text: "Persist before connect",
    }),
    /stored durably/,
  );
  await entered;
  let timer;
  try {
    const closing = f.bus.broker.close();
    assert.equal(
      await Promise.race([
        closing.then(() => true),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), 1000);
        }),
      ]),
      true,
      "Shutdown cannot wait for the socket connect event",
    );
    assert.equal(socket.destroyed, true);
    socket.emit("connect");
    assert.equal(writes, 0);
    assert.equal(f.bus.queue(ctx.h).summary(target.key).count, 1);
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
});

test("Codex coalesces unread notices, cancels stale wakes and retries failed wakes", async (t) => {
  const f = await busFixture(t);
  const sender = await f.prepare("batch-sender", "claude");
  const recipient = await f.prepare("batch-recipient", "codex");
  // This test covers wake mechanics with bursts beyond the per-peer send budget.
  f.bus.broker.sendBudget = {
    senderPerMinute: 100,
    pairPerTenMinutes: 100,
    replyDepth: 12,
  };
  hostRegister(f, sender, "native-sender");
  const target = hostRegister(f, recipient, "native-recipient");
  const ctx = f.bus.broker.access.record(recipient.id);
  const output = path.join(f.root, "batch-wakes.jsonl");
  const command = path.join(f.root, "batch-wake");
  fs.writeFileSync(
    command,
    `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`,
    { mode: 0o700 },
  );
  provisionLaunch(f, recipient.id, { command });
  const send = async (text) => {
    const response = await requestBus(sender.launch.env, "tools/call", {
      name: "peer_send",
      arguments: { to: target.key, text },
    });
    assert.equal(response.error, undefined);
    assert.notEqual(response.result.isError, true);
  };
  const read = async () => {
    const response = await requestBus(recipient.launch.env, "tools/call", {
      name: "inbox_read",
      arguments: {},
    });
    assert.equal(response.error, undefined);
    assert.notEqual(response.result.isError, true);
    return response.result.content[0].text;
  };
  const wakes = () => fs.readFileSync(output, "utf8").trim().split("\n").length;
  const resolve = async () => ({ id: "native-recipient" });
  f.bus.bindings = { resolve };
  for (let i = 0; i < 10; i++) {
    await send(`Batch message ${i}`);
    await f.bus.broker.drainWakes();
  }
  assert.equal(wakes(), 1);
  assert.equal(f.bus.queue(ctx.h).summary(target.key).count, 10);
  assert.match(await read(), /Batch message/);
  assert.equal(f.bus.queue(ctx.h).summary(target.key).count, 2);
  await send("Still same batch");
  await f.bus.broker.drainWakes();
  assert.equal(wakes(), 1, "Partial reads retain the existing notice");
  assert.match(await read(), /Still same batch/);
  await send("Fresh batch");
  await f.bus.broker.drainWakes();
  assert.equal(wakes(), 2);
  assert.match(await read(), /Fresh batch/);

  let enter, release;
  const entered = new Promise((done) => {
    enter = done;
  });
  const gate = new Promise((done) => {
    release = done;
  });
  t.after(() => release());
  f.bus.bindings.resolve = async () => {
    enter();
    await gate;
    return { id: "native-recipient" };
  };
  await send("Read before wake");
  await entered;
  assert.match(await read(), /Read before wake/);
  release();
  await f.bus.broker.drainWakes();
  assert.equal(wakes(), 2, "Already acknowledged messages never enqueue a late wake");

  f.bus.bindings.resolve = async () => ({ id: "wrong-native" });
  await send("Failed proof");
  await f.bus.broker.drainWakes();
  assert.equal(wakes(), 2);
  f.bus.bindings.resolve = resolve;
  await send("Retry after failure");
  await f.bus.broker.drainWakes();
  assert.equal(wakes(), 3);
  const remaining = await read();
  assert.match(remaining, /Failed proof/);
  assert.match(remaining, /Retry after failure/);
});

async function openCodePair(t) {
  const f = await busFixture(t);
  const sender = await f.prepare("prompt-sender", "claude");
  hostRegister(f, sender, "native-sender");
  const recipient = await f.prepare("prompt-idle", "opencode");
  f.natives.set(recipient.id, "ses_idle");
  const send = async (text) => {
    const response = await requestBus(sender.launch.env, "tools/call", {
      name: "peer_send",
      arguments: { to: "opencode-prompt-idle--ses_idle", text },
    });
    assert.equal(response.error, undefined);
    assert.notEqual(response.result.isError, true, JSON.stringify(response));
    await f.bus.broker.drainWakes();
    return response.result.content[0].text;
  };
  const read = async () =>
    (
      await requestBus(recipient.launch.env, "tools/call", {
        name: "inbox_read",
        ...recipient.caller,
      })
    ).result.content[0].text;
  return { f, sender, recipient, send, read };
}

test("OpenCode is woken by a queued prompt for every message", async (t) => {
  const { f, recipient, send, read } = await openCodePair(t);
  const sent = await send("First message");
  const id = sent.match(/\(id ([^)]+)\)/)[1];
  assert.equal(f.prompts.length, 1);
  const [{ params, ...command }] = f.prompts;
  assert.deepEqual(command, { id: recipient.id, name: "session.prompt" });
  assert.equal(params.sessionID, "ses_idle");
  assert.equal(params.delivery, "queue", "A wake never interrupts a running turn");
  assert.equal(params.resume, undefined, "An idle session starts a turn");
  assert.ok(params.text.includes(`inbox_read({"messageId":"${id}"})`));
  assert.doesNotMatch(params.text, /First message/);
  // The first turn may have ended without a read; the session is not left idle.
  await send("Second message");
  assert.equal(f.prompts.length, 2);
  assert.equal(f.prompts[1].params.resume, undefined);
  assert.notEqual(f.prompts[1].params.id, params.id);
  assert.match(await read(), /First message[\s\S]*Second message/);
});

/**
 * Stands in for the session's server as OpenCode 2.7.0 behaves: a prompt with a known id
 * is accepted and ignored, and one with `resume: false` waits for the next turn.
 */
function openCodeServer(f) {
  const known = new Set();
  const turns = [];
  let waiting = [];
  f.commands.send = async (_id, { params }) => {
    if (known.has(params.id)) return { ok: true };
    known.add(params.id);
    waiting.push(params.text);
    if (params.resume !== false) {
      turns.push(waiting);
      waiting = [];
    }
    return { ok: true };
  };
  return { turns, waiting: () => waiting };
}

test("a start-up notice that waits never swallows an OpenCode wake", async (t) => {
  const { f, recipient, send } = await openCodePair(t);
  const server = openCodeServer(f);
  const { broker } = f.bus;
  const wake = broker.wake.bind(broker);
  // The server comes up between the message's storage and its wake.
  broker.wake = async (...args) => {
    broker.wake = wake;
    await broker.openCode.serverUp(recipient.id);
    assert.equal(server.waiting().length, 1, "the notice waits");
    assert.equal(server.turns.length, 0);
    return wake(...args);
  };
  await send("Stored while it starts");
  assert.equal(server.turns.length, 1, "the wake starts a turn");
  assert.equal(server.turns[0].length, 2, "which takes the waiting notice along");
  await send("Later in the same batch");
  assert.equal(server.turns.length, 2);
  // A reconnect repeats neither.
  await broker.openCode.serverUp(recipient.id);
  await broker.openCode.serverUp(recipient.id);
  assert.equal(server.turns.length, 2);
  assert.equal(server.waiting().length, 0);
});

test("an OpenCode prompt the launch refuses is sent again with the next message", async (t) => {
  const { f, send, read } = await openCodePair(t);
  const accept = f.commands.send;
  f.commands.send = async () => ({ ok: false, reason: "another conversation is open" });
  assert.match(await send("Kept"), /stored durably/);
  assert.equal(f.prompts.length, 0);
  f.commands.send = accept;
  await send("Second");
  assert.equal(f.prompts.length, 1);
  assert.match(await read(), /Kept[\s\S]*Second/);
});

/** Waits for `count` prompts in all; fails instead of hanging without them. */
async function prompted(f, count) {
  for (const end = Date.now() + 5000; f.prompts.length < count;) {
    assert.ok(Date.now() < end, `${f.prompts.length} of ${count} prompts arrived`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("an OpenCode server that comes up joins the bus and hears of unread messages once", async (t) => {
  const { f, recipient, send, read } = await openCodePair(t);
  await send("Unread over a restart");
  await send("A later one");
  const wakes = f.prompts.map(({ params }) => params.id);
  assert.equal(wakes.length, 2);
  const { h } = f.bus.broker.access.record(recipient.id);
  const [peer] = trustedPeers(h).filter(
    ({ agentpierSessionId }) => agentpierSessionId === recipient.id,
  );
  unregister(h, peer.key);
  f.commands.onServer(recipient.id);
  await prompted(f, 3);
  const hint = f.prompts[2].params;
  assert.equal(hint.resume, false, "No turn starts for a reconnect");
  assert.match(hint.text, /\b2\b/);
  assert.ok(!wakes.includes(hint.id), "A waiting notice never stands for a wake");
  assert.ok(trustedPeers(h).some(({ key }) => key === peer.key));
  // Its id is the oldest unread message's, so a newer one does not bring it again:
  // OpenCode takes a prompt of a known id once.
  await send("The newest");
  await f.bus.broker.openCode.serverUp(recipient.id);
  assert.equal(f.prompts.length, 5);
  assert.equal(f.prompts[4].params.id, hint.id);
  await read();
  await f.bus.broker.openCode.serverUp(recipient.id);
  assert.equal(f.prompts.length, 5);
});

test("a lookup from before the OpenCode server answered does not cost its notice", async (t) => {
  const { f, sender, recipient, send } = await openCodePair(t);
  await send("Unread over a restart");
  const { h } = f.bus.broker.access.record(recipient.id);
  const [peer] = trustedPeers(h).filter(
    ({ agentpierSessionId }) => agentpierSessionId === recipient.id,
  );
  unregister(h, peer.key);
  const { resolve } = f.bindings;
  const early = Promise.withResolvers();
  const entered = Promise.withResolvers();
  t.after(() => early.resolve(null));
  let lookups = 0;
  f.bindings.resolve = async (session) => {
    if (session.id !== recipient.id || ++lookups > 1) return resolve(session);
    entered.resolve();
    return early.promise;
  };
  const listing = requestBus(sender.launch.env, "tools/call", { name: "peers_list" });
  await entered.promise;
  f.commands.onServer(recipient.id);
  // The server came up while that lookup ran; what it found is out of date.
  await new Promise((done) => setTimeout(done, 50));
  early.resolve(null);
  await listing;
  await prompted(f, 2);
  assert.equal(f.prompts[1].params.resume, false);
  assert.ok(lookups > 1);
});

test("a notice that fails when the OpenCode server comes up is logged without its contents", async (t) => {
  const { f, recipient, send } = await openCodePair(t);
  await send("Private words");
  const lines = [];
  f.bus.broker.log = (line) => lines.push(line);
  const logged = async (count) => {
    for (const end = Date.now() + 5000; lines.length < count;) {
      assert.ok(Date.now() < end, "a log line");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const accept = f.commands.send;
  f.commands.send = async (_id, { params }) => {
    throw Object.assign(Error(`refused ${params.text}`), { code: "ECONNRESET" });
  };
  f.commands.onServer(recipient.id);
  await logged(1);
  f.commands.send = async () => ({ ok: false, reason: "another conversation is open" });
  f.commands.onServer(recipient.id);
  await logged(2);
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.match(line, /prompt-idle/);
    assert.doesNotMatch(line, /\n|Private words|new message|refused/);
  }
  assert.match(lines[0], /ECONNRESET/);
  // Without AgentBus, or stopped, there is nothing to join.
  f.commands.send = accept;
  const row = f.rows.get(recipient.id);
  f.rows.set(recipient.id, { ...row, agentbus: { enabled: false } });
  await f.bus.broker.openCode.serverUp(recipient.id);
  f.rows.set(recipient.id, { ...row, status: "stopped" });
  await f.bus.broker.openCode.serverUp(recipient.id);
  assert.equal(lines.length, 2);
});
