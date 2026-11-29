import test from "node:test";
import assert from "node:assert/strict";
import { Mux } from "../../server/features/device-bridges/protocol/mux.js";
import {
  encodeData,
  parseControl,
} from "../../server/features/device-bridges/protocol/frames.js";
import { LIMITS } from "../../server/features/device-bridges/protocol/constants.js";
import { collect, muxPair, pattern, ticks } from "../helpers/device-bridge-link.js";

const sha = "a".repeat(64);
const offline = () =>
  Object.assign(new Error("offline"), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
const until = async (predicate, limit = 2000) => {
  for (let i = 0; i < limit && !predicate(); i++) await ticks();
  assert.ok(predicate(), "condition not reached");
};

test("a stalled reader on one channel does not stop another channel or control messages", async () => {
  const accepted = new Map();
  const { server, client, ledger } = muxPair({
    onOpen: (channel, message) => accepted.set(message.name, channel),
  });
  client.onMessage("blob.has", (message) => ({ has: message.sha256 === sha }));
  const stalled = await server.open("connect", { name: "A" });
  const moving = await server.open("connect", { name: "B" });
  // A's consumer on the client never reads.
  stalled.stream(0).write(pattern(1, 1024 * 1024));
  const sent = pattern(2, 4 * 1024 * 1024);
  const received = collect(accepted.get("B").stream(0));
  moving.stream(0).end(sent);
  assert.ok(sent.equals(await received));
  assert.deepEqual(await server.request({ t: "blob.has", sha256: sha }), { has: true });
  await ticks(20);
  assert.equal(ledger.sentBytes("server", stalled.id), LIMITS.windowBytes);
  assert.equal(ledger.credits.filter((c) => c.ch === stalled.id).length, 0);
  assert.deepEqual(ledger.violations, []);
  // Reading A later lets the rest through.
  const rest = collect(accepted.get("A").stream(0));
  stalled.stream(0).end();
  assert.equal((await rest).length, 1024 * 1024);
});

test("credit is granted only after the consumer took the bytes", async () => {
  let accepted;
  const { server, ledger } = muxPair({ onOpen: (channel) => (accepted = channel) });
  const channel = await server.open("connect", {});
  channel.stream(0).write(pattern(3, 100 * 1024));
  const readable = accepted.stream(0);
  await until(() => ledger.sentBytes("server", channel.id) === 100 * 1024);
  await ticks(10);
  assert.equal(ledger.credits.length, 0, "a paused readable grants nothing");
  await new Promise((resolve) => readable.once("readable", resolve));
  let taken = 0;
  // A paused consumer reads until read() answers null, as Node expects.
  for (let chunk; (chunk = readable.read()) !== null;) taken += chunk.length;
  assert.ok(taken > 0);
  await until(() => ledger.credits.length > 0);
  const granted = ledger.credits.reduce((sum, c) => sum + c.bytes, 0);
  assert.ok(granted <= taken, "never more credit than the consumer took");
  assert.deepEqual(ledger.violations, []);
});

test("a writer sees write() return false once the window and its buffer are full", async () => {
  const { server } = muxPair({ onOpen: () => {} });
  const channel = await server.open("connect", {});
  const writable = channel.stream(0);
  let writes = 0;
  while (writable.write(Buffer.alloc(16 * 1024)) && writes < 1000) writes++;
  assert.ok(writes < 1000, "write() must eventually ask the writer to wait");
});

test("close(error) rejects open requests and errors every channel stream with that error", async () => {
  let held;
  const { server, client } = muxPair({
    onOpen: (channel, message) => {
      if (message.name === "slow") return new Promise(() => {});
      held = channel;
    },
  });
  client.onMessage("blob.has", () => new Promise(() => {}));
  const channel = await server.open("exec", { name: "fast" });
  const stdout = channel.stream(0);
  const streamError = new Promise((resolve) => stdout.once("error", resolve));
  const pendingOpen = server.open("exec", { name: "slow" });
  const pendingRequest = server.request({ t: "blob.has", sha256: sha });
  await ticks(5);
  const error = offline();
  server.close(error);
  await assert.rejects(pendingOpen, (e) => e.reason === "DEVICE_BRIDGE_OFFLINE");
  await assert.rejects(pendingRequest, (e) => e.reason === "DEVICE_BRIDGE_OFFLINE");
  assert.equal((await streamError).reason, "DEVICE_BRIDGE_OFFLINE");
  await assert.rejects(channel.exit, (e) => e.reason === "DEVICE_BRIDGE_OFFLINE");
  await channel.closed;
  await assert.rejects(server.open("exec", {}), (e) => e === error);
  await assert.rejects(
    server.request({ t: "blob.has", sha256: sha }),
    (e) => e === error,
  );
  assert.ok(held);
  client.close(offline());
  await held.closed;
});

test("more than 256 channels are refused locally", async () => {
  const { server, ledger } = muxPair({ onOpen: () => {} });
  const channels = [];
  for (let i = 0; i < LIMITS.channels; i++)
    channels.push(await server.open("connect", {}));
  const opens = () => ledger.messages.filter((m) => m.t === "open").length;
  const opensBefore = opens();
  await assert.rejects(server.open("connect", {}), {
    code: "DEVICE_BRIDGE_CHANNELS_EXHAUSTED",
  });
  assert.equal(opens(), opensBefore);
  channels[0].close();
  await channels[0].closed;
  const again = await server.open("connect", {});
  assert.equal(again.id, 2 * LIMITS.channels + 1);
});

test("the accepting side refuses an open beyond 256 channels too", async () => {
  const sent = [];
  const mux = new Mux({ side: "client", send: (f) => sent.push(f), onOpen: () => {} });
  for (let ch = 1; ch <= 2 * LIMITS.channels + 1; ch += 2)
    mux.receive(JSON.stringify({ t: "open", ch, kind: "connect" }));
  await ticks();
  const answers = sent.map((f) => parseControl(f));
  assert.equal(answers.filter((m) => m.t === "opened").length, LIMITS.channels);
  assert.deepEqual(
    answers.find((m) => m.t === "refused"),
    {
      t: "refused",
      ch: 2 * LIMITS.channels + 1,
      code: "DEVICE_BRIDGE_CHANNELS_EXHAUSTED",
    },
  );
});

test("a refused open rejects with the code and detail the peer gave", async () => {
  const { server } = muxPair({
    onOpen: () => {
      throw Object.assign(new Error("secret path /Users/x"), {
        code: "DEVICE_BRIDGE_VERB_REFUSED",
        detail: "pull",
      });
    },
  });
  await assert.rejects(server.open("exec", { args: ["pull"] }), (error) => {
    assert.equal(error.code, "DEVICE_BRIDGE_VERB_REFUSED");
    assert.equal(error.detail, "pull");
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
  const { server: plain } = muxPair({});
  await assert.rejects(plain.open("exec", {}), { code: "DEVICE_BRIDGE_UNSUPPORTED" });
});

test("an exec channel carries stdin, stdout and stderr, then eof, exit and close", async () => {
  const { server } = muxPair({
    onOpen: async (channel) => {
      const input = collect(channel.stream(2));
      setImmediate(async () => {
        const text = await input;
        channel.stream(0).write(Buffer.concat([Buffer.from("out:"), text]));
        channel.stream(1).write("err");
        await channel.exitWith({ code: 3, signal: null });
        channel.close();
      });
    },
  });
  const channel = await server.open("exec", { serial: "s", args: ["shell", "cat"] });
  const stdout = collect(channel.stream(0));
  const stderr = collect(channel.stream(1));
  channel.stream(2).end("hello");
  assert.equal((await stdout).toString(), "out:hello");
  assert.equal((await stderr).toString(), "err");
  assert.deepEqual(await channel.exit, { code: 3, signal: null });
  await channel.closed;
});

test("a close with a code errors the peer's streams with that code", async () => {
  let accepted;
  const { server } = muxPair({ onOpen: (channel) => (accepted = channel) });
  const channel = await server.open("spawn", {});
  const output = accepted.stream(0);
  const failed = new Promise((resolve) => output.once("error", resolve));
  channel.close("DEVICE_ADB_TIMEOUT");
  assert.equal((await failed).code, "DEVICE_ADB_TIMEOUT");
  await accepted.closed;
  await assert.rejects(accepted.exit, { code: "DEVICE_ADB_TIMEOUT" });
});

test("a plain close ends the peer's streams after the bytes already received", async () => {
  let accepted;
  const { server } = muxPair({ onOpen: (channel) => (accepted = channel) });
  const channel = await server.open("connect", {});
  channel.stream(0).write("last words");
  await ticks(5);
  channel.close();
  const got = await collect(accepted.stream(0));
  assert.equal(got.toString(), "last words");
  await assert.rejects(accepted.exit, { code: "DEVICE_BRIDGE_CHANNEL_CLOSED" });
});

test("destroying a stream closes its channel", async () => {
  let accepted;
  const { server } = muxPair({ onOpen: (channel) => (accepted = channel) });
  const channel = await server.open("connect", {});
  channel.stream(0).destroy();
  await channel.closed;
  await accepted.closed;
});

test("requests answer, fail with the handler's code, and time out", async () => {
  const { server, client } = muxPair({});
  client.onMessage("blob.has", (message) => {
    if (message.sha256 === sha) return { has: false };
    throw Object.assign(new Error("/private/path"), {
      code: "DEVICE_BRIDGE_BLOB_BROKEN",
    });
  });
  assert.deepEqual(await server.request({ t: "blob.has", sha256: sha }), { has: false });
  await assert.rejects(server.request({ t: "blob.has", sha256: "b".repeat(64) }), (e) => {
    assert.equal(e.code, "DEVICE_BRIDGE_BLOB_BROKEN");
    assert.doesNotMatch(e.message, /private/);
    return true;
  });
  const off = client.onMessage("blob.has", () => new Promise(() => {}));
  await assert.rejects(
    server.request({ t: "blob.has", sha256: sha }, { timeoutMs: 30 }),
    {
      code: "DEVICE_BRIDGE_TIMEOUT",
    },
  );
  off();
  await assert.rejects(server.request({ t: "blob.has", sha256: sha }), {
    code: "DEVICE_BRIDGE_UNHANDLED",
  });
});

test("notifications reach their handler without an answer", async () => {
  const { server, client } = muxPair({});
  const heard = new Promise((resolve) => server.onMessage("phones", resolve));
  client.send({ t: "phones", list: [{ identity: "x" }] });
  assert.deepEqual((await heard).list, [{ identity: "x" }]);
  assert.throws(() => server.onMessage("credit", () => {}), TypeError);
  assert.throws(() => server.onMessage("nope", () => {}), TypeError);
});

test("data over the granted window is a protocol error", () => {
  const mux = new Mux({ side: "client", send: () => {}, onOpen: () => {} });
  mux.receive(JSON.stringify({ t: "open", ch: 1, kind: "connect" }));
  for (let i = 0; i < LIMITS.windowBytes / LIMITS.frameBytes; i++)
    mux.receive(encodeData(1, 0, Buffer.alloc(LIMITS.frameBytes)));
  assert.throws(() => mux.receive(encodeData(1, 0, Buffer.alloc(1))), {
    code: "PROTOCOL",
  });
});

test("frames for channels that never existed, or opens of the wrong parity, are protocol errors", () => {
  const client = new Mux({ side: "client", send: () => {}, onOpen: () => {} });
  assert.throws(() => client.receive(encodeData(5, 0, Buffer.alloc(1))), {
    code: "PROTOCOL",
  });
  assert.throws(
    () => client.receive(JSON.stringify({ t: "open", ch: 2, kind: "exec" })),
    {
      code: "PROTOCOL",
    },
  );
  client.receive(JSON.stringify({ t: "open", ch: 3, kind: "exec" }));
  assert.throws(
    () => client.receive(JSON.stringify({ t: "open", ch: 1, kind: "exec" })),
    {
      code: "PROTOCOL",
    },
  );
  assert.throws(() => client.receive("{"), { code: "PROTOCOL" });
  const server = new Mux({ side: "server", send: () => {} });
  assert.throws(
    () => server.receive(JSON.stringify({ t: "credit", ch: 1, stream: 0, bytes: 1 })),
    { code: "PROTOCOL" },
  );
});

test("late frames for a channel that was closed are ignored", async () => {
  const { server } = muxPair({ onOpen: () => {} });
  const channel = await server.open("connect", {});
  channel.close();
  server.receive(encodeData(channel.id, 0, Buffer.from("late")));
  server.receive(JSON.stringify({ t: "credit", ch: channel.id, stream: 0, bytes: 10 }));
  server.receive(JSON.stringify({ t: "exit", ch: channel.id, code: 0, signal: null }));
});

test("above the high-water mark data waits while control messages still go out", async () => {
  const sent = [];
  let buffered = LIMITS.highWater + 1;
  const mux = new Mux({
    side: "server",
    send: (f) => sent.push(f),
    bufferedAmount: () => buffered,
  });
  const opening = mux.open("connect", {});
  mux.receive(JSON.stringify({ t: "opened", ch: 1 }));
  const channel = await opening;
  channel.stream(0).write(Buffer.alloc(1000));
  mux.send({ t: "phones", list: [] });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(sent.filter((f) => typeof f !== "string").length, 0);
  assert.ok(sent.some((f) => typeof f === "string" && parseControl(f).t === "phones"));
  buffered = 0;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(sent.filter((f) => typeof f !== "string").length, 1);
  mux.close();
});

test("channels share the socket round-robin", async () => {
  const order = [];
  const sent = [];
  const mux = new Mux({
    side: "server",
    send: (f) => {
      sent.push(f);
      if (typeof f !== "string") order.push(f.readUInt32BE(0));
    },
  });
  const channels = [];
  for (let i = 0; i < 3; i++) {
    const opening = mux.open("connect", {});
    mux.receive(JSON.stringify({ t: "opened", ch: 2 * i + 1 }));
    channels.push(await opening);
  }
  for (const channel of channels)
    channel.stream(0).write(Buffer.alloc(3 * LIMITS.frameBytes));
  await until(() => order.length === 9);
  assert.deepEqual(order, [1, 3, 5, 1, 3, 5, 1, 3, 5]);
  mux.close();
});

test("an invalid open or request rejects instead of throwing", async () => {
  const mux = new Mux({ side: "server", send: () => {} });
  await assert.rejects(mux.open("pull", {}), { code: "PROTOCOL" });
  await assert.rejects(mux.request({ t: "blob.has", sha256: "short" }), {
    code: "PROTOCOL",
  });
  const again = mux.open("exec", {});
  mux.receive(JSON.stringify({ t: "opened", ch: 1 }));
  assert.equal((await again).id, 1, "a refused message does not use up a channel number");
  mux.close();
});
