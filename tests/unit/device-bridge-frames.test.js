import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeData,
  encodeControl,
  encodeData,
  parseControl,
} from "../../server/features/device-bridges/protocol/frames.js";
import {
  CLOSE,
  LIMITS,
  PROTOCOL_MAJOR,
  acceptsProtocol,
} from "../../server/features/device-bridges/protocol/constants.js";

const protocolError = { code: "PROTOCOL" };

test("the constants carry the agreed limits, close codes and major", () => {
  assert.deepEqual(LIMITS, {
    frameBytes: 65536,
    windowBytes: 262144,
    highWater: 1048576,
    channels: 256,
    controlBytes: 65536,
    requests: 64,
  });
  assert.deepEqual(CLOSE, {
    normal: 1000,
    stopping: 1001,
    replaced: 4001,
    unpaired: 4003,
    protocol: 4400,
    heartbeat: 4408,
  });
  assert.equal(PROTOCOL_MAJOR, 1);
  assert.equal(acceptsProtocol(1), true);
  assert.equal(acceptsProtocol(0), false);
  assert.equal(acceptsProtocol(2), false);
  assert.equal(acceptsProtocol("1"), false);
});

test("a data frame has a five byte header: channel u32 big endian, then the stream", () => {
  const frame = encodeData(0x01020304, 1, Buffer.from("hi"));
  assert.deepEqual([...frame], [1, 2, 3, 4, 1, 0x68, 0x69]);
  const decoded = decodeData(frame);
  assert.equal(decoded.channel, 0x01020304);
  assert.equal(decoded.stream, 1);
  assert.equal(decoded.payload.toString(), "hi");
});

test("decodeData accepts an ArrayBuffer, as Node's WebSocket delivers it", () => {
  const frame = encodeData(7, 0, Buffer.from("abc"));
  const copy = frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.length);
  assert.equal(decodeData(copy).payload.toString(), "abc");
});

test("decodeData refuses a frame shorter than 5 bytes or with a payload over 65536", () => {
  assert.throws(() => decodeData(Buffer.alloc(4)), protocolError);
  assert.throws(() => decodeData(Buffer.alloc(0)), protocolError);
  const big = Buffer.alloc(5 + 65537);
  big.writeUInt32BE(1, 0);
  assert.throws(() => decodeData(big), protocolError);
  const limit = Buffer.alloc(5 + 65536);
  limit.writeUInt32BE(1, 0);
  assert.equal(decodeData(limit).payload.length, 65536);
});

test("decodeData refuses channel 0 and unknown streams", () => {
  assert.throws(() => decodeData(Buffer.from([0, 0, 0, 0, 0])), protocolError);
  assert.throws(() => decodeData(Buffer.from([0, 0, 0, 1, 3])), protocolError);
  assert.throws(() => decodeData("text"), protocolError);
});

test("encodeData refuses what decodeData would refuse", () => {
  assert.throws(() => encodeData(0, 0, Buffer.alloc(1)), protocolError);
  assert.throws(() => encodeData(2 ** 32, 0, Buffer.alloc(1)), protocolError);
  assert.throws(() => encodeData(1, 3, Buffer.alloc(1)), protocolError);
  assert.throws(() => encodeData(1, 0, Buffer.alloc(65537)), protocolError);
  assert.throws(() => encodeData(1, 0, "text"), protocolError);
});

test("parseControl reads the channel messages", () => {
  assert.deepEqual(parseControl('{"t":"open","ch":1,"kind":"exec","serial":"x"}'), {
    t: "open",
    ch: 1,
    kind: "exec",
    serial: "x",
  });
  for (const text of [
    '{"t":"opened","ch":3}',
    '{"t":"refused","ch":3,"code":"DEVICE_BRIDGE_VERB_REFUSED"}',
    '{"t":"credit","ch":3,"stream":2,"bytes":65536}',
    '{"t":"eof","ch":3,"stream":1}',
    '{"t":"exit","ch":3,"code":0,"signal":null}',
    '{"t":"exit","ch":3,"code":null,"signal":"SIGTERM"}',
    '{"t":"close","ch":3}',
    '{"t":"close","ch":3,"code":"DEVICE_ADB_TIMEOUT"}',
    '{"t":"answer","id":4,"has":true}',
    '{"t":"failed","id":4,"code":"DEVICE_BRIDGE_TIMEOUT"}',
    '{"t":"blob.has","id":9,"sha256":"' + "a".repeat(64) + '"}',
    '{"t":"hello","protocol":1,"hash":"h","autoUpdate":true}',
    '{"t":"welcome","bridgeId":"b-000000000001","protocol":1}',
    '{"t":"update","hash":"h","url":"/bridge/agentpier-bridge.mjs"}',
    '{"t":"phones","list":[]}',
  ])
    assert.equal(parseControl(text).t, JSON.parse(text).t, text);
});

test("parseControl refuses unknown types and an open without ch", () => {
  assert.throws(() => parseControl('{"t":"nope"}'), protocolError);
  assert.throws(() => parseControl('{"t":"constructor"}'), protocolError);
  assert.throws(() => parseControl('{"t":"toString"}'), protocolError);
  assert.throws(() => parseControl('{"ch":1}'), protocolError);
  assert.throws(() => parseControl('{"t":"open","kind":"exec"}'), protocolError);
});

test("parseControl refuses wrong field types and non-JSON", () => {
  for (const text of [
    "not json",
    "[]",
    "null",
    '"open"',
    '{"t":"open","ch":0,"kind":"exec"}',
    '{"t":"open","ch":1.5,"kind":"exec"}',
    '{"t":"open","ch":"1","kind":"exec"}',
    '{"t":"open","ch":4294967296,"kind":"exec"}',
    '{"t":"open","ch":1,"kind":"pull"}',
    '{"t":"credit","ch":1,"stream":3,"bytes":1}',
    '{"t":"credit","ch":1,"stream":0,"bytes":0}',
    '{"t":"credit","ch":1,"stream":0,"bytes":262145}',
    '{"t":"exit","ch":1,"code":"0","signal":null}',
    '{"t":"exit","ch":1,"code":0}',
    '{"t":"refused","ch":1,"code":"lower case"}',
    '{"t":"refused","ch":1,"code":"X","detail":7}',
    '{"t":"answer"}',
    '{"t":"answer","id":0}',
    '{"t":"opened","ch":1,"id":-1}',
    '{"t":"blob.has","id":1,"sha256":"xyz"}',
    '{"t":"hello","protocol":"1"}',
    '{"t":"hello","protocol":1,"autoUpdate":"yes"}',
    '{"t":"phones","list":{}}',
  ])
    assert.throws(() => parseControl(text), protocolError, text);
});

test("parseControl refuses text over 64 KiB, counted in bytes", () => {
  const filler = "ü".repeat(32768);
  assert.throws(
    () => parseControl(JSON.stringify({ t: "phones", list: [filler] })),
    protocolError,
  );
  assert.equal(
    parseControl(JSON.stringify({ t: "phones", list: ["x".repeat(60000)] })).t,
    "phones",
  );
});

test("encodeControl checks the message the same way and keeps it under the limit", () => {
  assert.equal(encodeControl({ t: "opened", ch: 1 }), '{"t":"opened","ch":1}');
  assert.throws(() => encodeControl({ t: "opened" }), protocolError);
  assert.throws(
    () => encodeControl({ t: "phones", list: ["x".repeat(70000)] }),
    protocolError,
  );
});
