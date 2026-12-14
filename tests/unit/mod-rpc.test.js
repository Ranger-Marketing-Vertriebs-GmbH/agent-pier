import assert from "node:assert/strict";
import { test } from "node:test";
import { createRpcPeer } from "../../server/features/mods/mod-rpc.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function pair(aOptions = {}, bOptions = {}) {
  let a;
  let b;
  const garbageA = [];
  const garbageB = [];
  a = createRpcPeer({
    write: (line) => b.feed(line),
    onRequest: async () => null,
    onGarbage: (line) => garbageA.push(line),
    ...aOptions,
  });
  b = createRpcPeer({
    write: (line) => a.feed(line),
    onRequest: async () => null,
    onGarbage: (line) => garbageB.push(line),
    ...bOptions,
  });
  return { a, b, garbageA, garbageB };
}

function lone(options = {}) {
  const written = [];
  const garbage = [];
  const peer = createRpcPeer({
    write: (line) => written.push(line),
    onRequest: async () => "ok",
    onGarbage: (line) => garbage.push(line),
    ...options,
  });
  return { peer, written, garbage };
}

test("two peers answer each other's requests", async () => {
  const { a, b } = pair(
    { onRequest: async (method, params) => ({ from: "a", method, params }) },
    { onRequest: async (method, params) => ({ from: "b", method, params }) },
  );
  assert.deepEqual(await a.request("ping", { n: 1 }, 1000), {
    from: "b",
    method: "ping",
    params: { n: 1 },
  });
  assert.deepEqual(await b.request("pong", [2], 1000), {
    from: "a",
    method: "pong",
    params: [2],
  });
});

test("written lines are single newline-terminated JSON-RPC 2.0 messages with numeric ids", () => {
  const { peer, written } = lone();
  peer.request("x", { a: 1 }, 1000).catch(() => {});
  peer.notify("n", { b: 2 });
  assert.equal(written.length, 2);
  assert.ok(
    written.every(
      (line) => line.endsWith("\n") && line.indexOf("\n") === line.length - 1,
    ),
  );
  const first = JSON.parse(written[0]);
  assert.equal(first.jsonrpc, "2.0");
  assert.equal(typeof first.id, "number");
  assert.equal(first.method, "x");
  const second = JSON.parse(written[1]);
  assert.equal("id" in second, false);
  peer.close();
});

test("a split chunk is one message and several messages in one chunk all arrive", async () => {
  const seen = [];
  const { peer } = lone({
    onRequest: async (method) => seen.push(method),
  });
  peer.feed('{"jsonrpc":"2.0",');
  await tick();
  assert.deepEqual(seen, []);
  peer.feed('"id":1,"method":"one"}\n{"jsonrpc":"2.0","id":2,"method":"two"}\n');
  await tick();
  assert.deepEqual(seen, ["one", "two"]);
});

test("Buffer chunks that split a multibyte character decode correctly", async () => {
  const seen = [];
  const { peer } = lone({ onRequest: async (_m, params) => seen.push(params) });
  const bytes = Buffer.from('{"jsonrpc":"2.0","id":1,"method":"m","params":"äö€"}\n');
  const cut = bytes.indexOf(0xc3) + 1;
  peer.feed(bytes.subarray(0, cut));
  peer.feed(bytes.subarray(cut));
  await tick();
  assert.deepEqual(seen, ["äö€"]);
});

test("non-JSON lines and non-object JSON go to onGarbage without throwing", async () => {
  const { peer, garbage, written } = lone();
  peer.feed("not json\n");
  peer.feed('42\n[]\nnull\n"s"\n');
  peer.feed('{"jsonrpc":"1.0","id":1,"method":"m"}\n');
  peer.feed('{"foo":1}\n');
  await tick();
  assert.equal(garbage.length, 7);
  assert.equal(garbage[0], "not json");
  assert.deepEqual(written, []);
});

test("blank lines are ignored", () => {
  const { peer, garbage } = lone();
  peer.feed("\n\r\n  \n");
  assert.deepEqual(garbage, []);
});

test("a line over 1 MiB goes to onGarbage once and framing recovers", async () => {
  const seen = [];
  const { peer, garbage } = lone({ onRequest: async (method) => seen.push(method) });
  const big = "x".repeat(1024 * 1024 + 10);
  peer.feed(big.slice(0, 600_000));
  peer.feed(big.slice(600_000));
  peer.feed('tail\n{"jsonrpc":"2.0","id":1,"method":"after"}\n');
  await tick();
  assert.equal(garbage.length, 1);
  assert.ok(garbage[0].length <= 1024);
  assert.deepEqual(seen, ["after"]);
});

test("a complete line over 1 MiB in one chunk is garbage", async () => {
  const seen = [];
  const { peer, garbage } = lone({ onRequest: async (method) => seen.push(method) });
  peer.feed(`${"y".repeat(1024 * 1024 + 1)}\n{"jsonrpc":"2.0","id":1,"method":"ok"}\n`);
  await tick();
  assert.equal(garbage.length, 1);
  assert.deepEqual(seen, ["ok"]);
});

test("request times out with MOD_TIMEOUT and a late response is dropped", async () => {
  const { peer, written, garbage } = lone();
  const pending = peer.request("slow", {}, 50);
  await assert.rejects(pending, { code: "MOD_TIMEOUT" });
  const { id } = JSON.parse(written[0]);
  peer.feed(`${JSON.stringify({ jsonrpc: "2.0", id, result: 1 })}\n`);
  await tick();
  assert.deepEqual(garbage, []);
});

test("timers are injectable and cleared when a response arrives", async () => {
  const set = [];
  const cleared = [];
  const timers = {
    setTimeout: (fn, ms) => {
      set.push(ms);
      return set.length;
    },
    clearTimeout: (handle) => cleared.push(handle),
  };
  const { peer, written } = lone({ timers });
  const pending = peer.request("m", {}, 777);
  assert.deepEqual(set, [777]);
  peer.feed(
    `${JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(written[0]).id, result: "r" })}\n`,
  );
  assert.equal(await pending, "r");
  assert.deepEqual(cleared, [1]);
});

test("close rejects open requests with MOD_STOPPED, ignores feed and rejects new requests", async () => {
  const { peer, written } = lone();
  const open = peer.request("m", {}, 10_000);
  peer.close();
  await assert.rejects(open, { code: "MOD_STOPPED" });
  const before = written.length;
  peer.feed('{"jsonrpc":"2.0","id":9,"method":"late"}\n');
  await tick();
  assert.equal(written.length, before);
  await assert.rejects(peer.request("m", {}, 100), { code: "MOD_STOPPED" });
  peer.notify("n", {});
  assert.equal(written.length, before);
  peer.close();
});

test("close carries the given reason's message and keeps MOD_STOPPED as code", async () => {
  const { peer } = lone();
  const open = peer.request("m", {}, 10_000);
  peer.close(new Error("process exited"));
  await assert.rejects(open, { code: "MOD_STOPPED", message: /process exited/ });
});

test("a handler error travels as a JSON-RPC error and rejects with its code", async () => {
  const { a } = pair(
    {},
    {
      onRequest: async () => {
        throw Object.assign(new Error("nope"), { code: "MOD_DENIED", status: 403 });
      },
    },
  );
  await assert.rejects(a.request("m", {}, 1000), (error) => {
    assert.equal(error.code, "MOD_DENIED");
    assert.equal(error.status, 403);
    assert.equal(error.message, "nope");
    return true;
  });
});

test("the error response uses code -32000 with data.code and data.status", async () => {
  const { peer, written } = lone({
    onRequest: async () => {
      throw Object.assign(new Error("bad"), { code: "X", status: 400 });
    },
  });
  peer.feed('{"jsonrpc":"2.0","id":5,"method":"m"}\n');
  await tick();
  assert.deepEqual(JSON.parse(written[0]), {
    jsonrpc: "2.0",
    id: 5,
    error: { code: -32000, message: "bad", data: { code: "X", status: 400 } },
  });
});

test("a synchronously throwing handler and a non-Error rejection are answered, not thrown", async () => {
  const { peer, written } = lone({
    onRequest: (method) => {
      if (method === "sync") throw new Error("sync boom");
      return Promise.reject("plain");
    },
  });
  assert.doesNotThrow(() => {
    peer.feed('{"jsonrpc":"2.0","id":1,"method":"sync"}\n');
    peer.feed('{"jsonrpc":"2.0","id":2,"method":"plain"}\n');
  });
  await tick();
  assert.equal(written.length, 2);
  assert.equal(JSON.parse(written[0]).error.message, "sync boom");
  assert.equal(JSON.parse(written[1]).error.code, -32000);
});

test("a response with an unknown id is dropped silently", async () => {
  const { peer, garbage } = lone();
  assert.doesNotThrow(() =>
    peer.feed(
      '{"jsonrpc":"2.0","id":999,"result":1}\n{"jsonrpc":"2.0","id":null,"error":{}}\n',
    ),
  );
  await tick();
  assert.deepEqual(garbage, []);
});

test("a malformed error object still rejects the request", async () => {
  const { peer, written } = lone();
  const pending = peer.request("m", {}, 1000);
  const { id } = JSON.parse(written[0]);
  peer.feed(`${JSON.stringify({ jsonrpc: "2.0", id, error: "weird" })}\n`);
  await assert.rejects(pending, (error) => error instanceof Error);
});

test("notifications reach onNotification and never produce a response", async () => {
  const notes = [];
  const { peer, written } = lone({ onNotification: (m, p) => notes.push([m, p]) });
  peer.feed('{"jsonrpc":"2.0","method":"event","params":{"a":1}}\n');
  await tick();
  assert.deepEqual(notes, [["event", { a: 1 }]]);
  assert.deepEqual(written, []);
});

test("a throwing onNotification or onGarbage never escapes feed", async () => {
  const { peer } = lone({
    onNotification: () => {
      throw new Error("x");
    },
    onGarbage: () => {
      throw new Error("y");
    },
  });
  assert.doesNotThrow(() => {
    peer.feed('{"jsonrpc":"2.0","method":"event"}\nnot json\n');
  });
  await tick();
});

test("a write that throws rejects the request and does not leak a pending entry", async () => {
  const peer = createRpcPeer({
    write: () => {
      throw new Error("pipe closed");
    },
    onRequest: async () => null,
  });
  await assert.rejects(peer.request("m", {}, 10_000), /pipe closed/);
  assert.doesNotThrow(() => peer.notify("n", {}));
  peer.close();
});

test("many one-byte chunks into a near-full buffer stay linear", async () => {
  const seen = [];
  const { peer, garbage } = lone({ onRequest: async (method) => seen.push(method) });
  // Leaves room for 50k more characters, so no chunk overflows the line limit.
  peer.feed("z".repeat(1024 * 1024 - 60_000));
  const started = performance.now();
  for (let i = 0; i < 50_000; i += 1) peer.feed("z");
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `framing took ${elapsed} ms`);
  assert.deepEqual(garbage, []);
  peer.feed('\n{"jsonrpc":"2.0","id":2,"method":"after"}\n');
  await tick();
  assert.equal(garbage.length, 1); // the long line is not JSON
  assert.deepEqual(seen, ["after"]);
});
