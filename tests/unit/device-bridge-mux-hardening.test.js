// Regressions from the review of the device bridge mux: timers, memory, handler
// and consumer errors, request limits and writes after a close.
import test from "node:test";
import assert from "node:assert/strict";
import v8 from "node:v8";
import vm from "node:vm";
import { Mux } from "../../server/features/device-bridges/protocol/mux.js";
import {
  encodeData,
  parseControl,
} from "../../server/features/device-bridges/protocol/frames.js";
import {
  DRAIN_POLL_MS,
  LIMITS,
} from "../../server/features/device-bridges/protocol/constants.js";
import { muxPair, ticks } from "../helpers/device-bridge-link.js";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc");

async function opened(mux, kind, count) {
  const channels = [];
  for (let i = 0; i < count; i++) {
    const opening = mux.open(kind, {}, { timeoutMs: 1e9 });
    mux.receive(JSON.stringify({ t: "opened", ch: 2 * i + 1 }));
    channels.push(await opening);
  }
  return channels;
}

test("a socket above the high-water mark keeps one scheduler timer, however busy the channels", async () => {
  const live = new Set();
  let most = 0;
  const watch = (handle) => {
    live.add(handle);
    most = Math.max(most, live.size);
    return handle;
  };
  const timers = {
    setImmediate: (fn) => {
      const handle = setImmediate(() => {
        live.delete(handle);
        fn();
      });
      return watch(handle);
    },
    setTimeout: (fn, ms) => {
      if (ms !== DRAIN_POLL_MS) return setTimeout(fn, ms);
      const handle = setTimeout(() => {
        live.delete(handle);
        fn();
      }, ms);
      return watch(handle);
    },
    clearTimeout: (handle) => {
      live.delete(handle);
      clearTimeout(handle);
    },
  };
  let buffered = 0;
  const owed = new Map();
  const mux = new Mux({
    side: "server",
    timers,
    bufferedAmount: () => buffered,
    send: (frame) => {
      if (typeof frame === "string") return;
      buffered += frame.length;
      const ch = frame.readUInt32BE(0);
      owed.set(ch, (owed.get(ch) ?? 0) + frame.length - 5);
    },
  });
  const channels = await opened(mux, "connect", 16);
  const feed = (channel) => {
    while (channel.stream(0).write(Buffer.alloc(4000)));
  };
  for (const channel of channels) {
    feed(channel);
    channel.stream(0).on("drain", () => feed(channel));
  }
  for (let round = 0; round < 40; round++) {
    await new Promise((resolve) => setTimeout(resolve, DRAIN_POLL_MS + 5));
    buffered = 0;
    for (const [ch, bytes] of owed)
      for (let left = bytes; left > 0; left -= LIMITS.windowBytes)
        mux.receive(
          JSON.stringify({
            t: "credit",
            ch,
            stream: 0,
            bytes: Math.min(left, LIMITS.windowBytes),
          }),
        );
    owed.clear();
  }
  mux.close();
  assert.equal(most, 1, `at most one scheduler timer may be armed, saw ${most}`);
});

test("tiny frames on unread streams keep bounded memory per channel", async () => {
  const mux = new Mux({ side: "server", send: () => {} });
  const [channel] = await opened(mux, "exec", 1);
  gc();
  const before = process.memoryUsage();
  for (const stream of [0, 1])
    for (let i = 0; i < LIMITS.windowBytes; i++)
      mux.receive(encodeData(channel.id, stream, Buffer.from([i & 255])));
  gc();
  const after = process.memoryUsage();
  const retained =
    after.heapUsed + after.arrayBuffers - (before.heapUsed + before.arrayBuffers);
  // Two full windows of payload are 512 KiB; allow for bookkeeping, not frames.
  assert.ok(
    retained < 3 * 1024 * 1024,
    `retained ${(retained / 1048576).toFixed(1)} MiB`,
  );
  mux.close();
});

test("data on a stream that does not flow in the sender's direction is a protocol error", async () => {
  const server = new Mux({ side: "server", send: () => {} });
  const [exec] = await opened(server, "exec", 1);
  // stdin flows from the opener only.
  assert.throws(() => server.receive(encodeData(exec.id, 2, Buffer.from("x"))), {
    code: "PROTOCOL",
  });
  const client = new Mux({ side: "client", send: () => {}, onOpen: () => {} });
  client.receive(JSON.stringify({ t: "open", ch: 1, kind: "exec" }));
  assert.throws(() => client.receive(encodeData(1, 0, Buffer.from("x"))), {
    code: "PROTOCOL",
  });
  client.receive(JSON.stringify({ t: "open", ch: 3, kind: "connect" }));
  assert.throws(() => client.receive(encodeData(3, 1, Buffer.from("x"))), {
    code: "PROTOCOL",
  });
  assert.throws(() => client.receive(JSON.stringify({ t: "eof", ch: 1, stream: 0 })), {
    code: "PROTOCOL",
  });
  client.receive(encodeData(1, 2, Buffer.from("stdin is fine")));
  server.close();
  client.close();
});

test("writing a stream this end does not write fails that write", async () => {
  const mux = new Mux({ side: "server", send: () => {} });
  const [exec] = await opened(mux, "exec", 1);
  const stdout = exec.stream(0);
  const failed = new Promise((resolve) => stdout.once("error", resolve));
  stdout.write("nope");
  assert.equal((await failed).code, "DEVICE_BRIDGE_STREAM_READ_ONLY");
  mux.close();
});

test("a notification handler's sync throw and async rejection reach onError, not the caller", async () => {
  const errors = [];
  const mux = new Mux({ side: "server", send: () => {}, onError: (e) => errors.push(e) });
  mux.onMessage("phones", (message) => {
    if (message.list.length) throw new Error("sync");
    return Promise.reject(new Error("async"));
  });
  mux.receive(JSON.stringify({ t: "phones", list: [1] }));
  mux.receive(JSON.stringify({ t: "phones", list: [] }));
  mux.onMessage("update", async (message) => message.list.map((x) => x));
  mux.receive(JSON.stringify({ t: "update", hash: "h", url: "/u" }));
  await ticks(2);
  assert.deepEqual(
    errors.map((e) => e.message.slice(0, 5)),
    ["sync", "async", "Canno"],
  );
});

test("a consumer that throws in its data handler loses its channel, not the link", async () => {
  const errors = [];
  const accepted = [];
  const { server, client } = muxPair({
    onOpen: (channel) => accepted.push(channel),
    client: { onError: (e) => errors.push(e) },
  });
  const [bad, good] = [await server.open("exec", {}), await server.open("exec", {})];
  accepted[0].stream(2).on("data", () => {
    throw new Error("consumer bug");
  });
  const got = [];
  accepted[1].stream(2).on("data", (chunk) => got.push(chunk));
  bad.stream(2).write("boom");
  await bad.closed;
  good.stream(2).write("fine");
  await ticks(5);
  assert.equal(Buffer.concat(got).toString(), "fine");
  assert.equal(errors[0].message, "consumer bug");
  assert.equal(client.closed, false);
  server.close();
  client.close();
});

test("incoming requests above the limit are answered busy", async () => {
  const sent = [];
  const mux = new Mux({ side: "client", send: (f) => sent.push(f) });
  mux.onMessage("blob.has", () => new Promise(() => {}));
  for (let id = 1; id <= LIMITS.requests + 1; id++)
    mux.receive(JSON.stringify({ t: "blob.has", id, sha256: "a".repeat(64) }));
  await ticks(2);
  const answers = sent.map((f) => parseControl(f));
  assert.deepEqual(answers, [
    { t: "failed", id: LIMITS.requests + 1, code: "DEVICE_BRIDGE_BUSY" },
  ]);
  mux.close();
});

test("after a plain remote close, writes fail instead of vanishing", async () => {
  let accepted;
  const { server } = muxPair({ onOpen: (channel) => (accepted = channel) });
  const channel = await server.open("connect", {});
  const socket = accepted.stream(0);
  channel.close();
  await accepted.closed;
  const failed = new Promise((resolve) => socket.once("error", resolve));
  socket.write("too late");
  assert.equal((await failed).code, "DEVICE_BRIDGE_CHANNEL_CLOSED");
});
