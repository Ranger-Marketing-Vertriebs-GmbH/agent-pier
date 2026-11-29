import test from "node:test";
import assert from "node:assert/strict";
import {
  DeviceVideoPlayer,
  STALL_RETRY_MS,
  VIDEO_KINDS,
  canDecodeVideo,
  codecOf,
  isVideoMessage,
  nalUnits,
  parseVideoMessage,
} from "../../web/features/devices/view/device-video.js";
import {
  VIDEO,
  packetMessage,
  sessionMessage,
} from "../../server/features/devices/device-video-stream.js";

// The view's side of a device's video (device-video.js): the messages as the
// server builds them (device-video-stream.js), and the player on a decoder that is
// a stand-in for WebCodecs.
const hex = (text) => Buffer.from(text.replace(/\s+/g, ""), "hex");
// The parameter sets the pinned device's encoder sent for 720 x 1600.
const config = hex(
  "00000001 6742c02a 8d680b40 c9a42020 2020f088 46a00000 000168ce 01a835c8",
);
const arrayBuffer = (bytes) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
const message = (bytes) => parseVideoMessage(arrayBuffer(bytes));
const key = (n) =>
  message(packetMessage(VIDEO.key, BigInt(n) * 1000n, hex(`0000000165 0${n}`)));
const delta = (n) =>
  message(packetMessage(VIDEO.delta, BigInt(n) * 1000n, hex(`0000000161 0${n}`)));
const configured = () => message(packetMessage(VIDEO.config, 0n, config));

test("the view reads the server's video messages, and tells them from a picture", () => {
  assert.deepEqual(VIDEO_KINDS, { 1: "session", 2: "config", 3: "key", 4: "delta" });
  assert.deepEqual(message(sessionMessage(720, 1600)), {
    kind: "session",
    width: 720,
    height: 1600,
  });
  const parsed = message(packetMessage(VIDEO.key, 56756269n, hex("0000000165b8")));
  assert.equal(parsed.kind, "key");
  assert.equal(parsed.pts, 56756269);
  assert.deepEqual([...parsed.data], [0, 0, 0, 1, 0x65, 0xb8]);
  assert.equal(configured().kind, "config");
  assert.equal(delta(1).kind, "delta");
  // A picture frame starts with the 00 of its header's length.
  const picture = arrayBuffer(hex("00000002 7b7d 89504e47"));
  assert.equal(isVideoMessage(picture), false);
  assert.equal(parseVideoMessage(picture), null);
  assert.equal(isVideoMessage(arrayBuffer(sessionMessage(1, 1))), true);
  for (const bad of [
    hex("09 0000000000000000 aa"),
    hex("01 000002d0"),
    hex("01 00000000 00000640"),
    hex("01 00002001 00000640"),
    hex("03 0000000000000000"),
    Buffer.alloc(0),
  ])
    assert.equal(parseVideoMessage(arrayBuffer(bad)), null, bad.toString("hex"));
  assert.equal(parseVideoMessage("text"), null);
});

test("the codec is named from the config packet's parameter set", () => {
  assert.equal(codecOf(config), "avc1.42c02a");
  assert.deepEqual(
    nalUnits(config).map((unit) => unit[0] & 0x1f),
    [7, 8],
  );
  // Start codes of three bytes as well.
  assert.deepEqual(
    nalUnits(hex("000001 6764001f 000001 68ee")).map((unit) =>
      Buffer.from(unit).toString("hex"),
    ),
    ["6764001f", "68ee"],
  );
  assert.equal(codecOf(hex("000001 6764001f")), "avc1.64001f");
  assert.equal(codecOf(hex("00000001 68ce01a8")), null);
  assert.equal(codecOf(new Uint8Array(0)), null);
});

test("video needs a secure context and WebCodecs", () => {
  const VideoDecoder = function () {};
  const EncodedVideoChunk = function () {};
  assert.equal(
    canDecodeVideo({ isSecureContext: true, VideoDecoder, EncodedVideoChunk }),
    true,
  );
  // Plain HTTP on another host than localhost: the browser offers no decoder there.
  assert.equal(
    canDecodeVideo({ isSecureContext: false, VideoDecoder, EncodedVideoChunk }),
    false,
  );
  assert.equal(canDecodeVideo({ isSecureContext: true }), false);
  assert.equal(canDecodeVideo({ isSecureContext: true, VideoDecoder }), false);
  assert.equal(canDecodeVideo({}), false);
});

// WebCodecs as the player uses it: what was configured and decoded is recorded, and
// each decoded chunk comes out as a frame of the stand-in's size.
function codecs({ supported = true, width = 720, height = 1600 } = {}) {
  const made = [];
  const scope = {
    asked: [],
    made,
    queue: 0,
    fail: null,
    VideoDecoder: class {
      static async isConfigSupported(init) {
        scope.asked.push(init);
        return { supported };
      }
      constructor(init) {
        Object.assign(this, { init, state: "unconfigured", decoded: [], closes: 0 });
        made.push(this);
      }
      get decodeQueueSize() {
        return scope.queue;
      }
      configure(init) {
        this.configured = init;
        this.state = "configured";
      }
      decode(chunk) {
        if (scope.fail) throw Error(scope.fail);
        this.decoded.push(chunk);
        const frame = {
          displayWidth: width,
          displayHeight: height,
          timestamp: chunk.timestamp,
          closed: false,
          close() {
            frame.closed = true;
          },
        };
        scope.frames.push(frame);
        this.init.output(frame);
      }
      close() {
        this.state = "closed";
        this.closes++;
      }
    },
    EncodedVideoChunk: class {
      constructor(init) {
        Object.assign(this, init);
      }
    },
    frames: [],
  };
  return scope;
}
function surface() {
  const drawn = [];
  return {
    width: 300,
    height: 150,
    drawn,
    getContext: () => ({ drawImage: (frame) => drawn.push(frame.timestamp) }),
  };
}
function playing(options) {
  const scope = codecs(options);
  const heard = { frames: [], errors: 0, stalls: 0 };
  const player = new DeviceVideoPlayer({
    scope,
    onFrame: (size) => heard.frames.push(size),
    onError: () => heard.errors++,
    onStall: () => heard.stalls++,
  });
  const feed = async (...messages) => {
    for (const entry of messages) player.push(entry);
    await player.work;
  };
  return { scope, player, heard, feed };
}

test("the player configures the decoder from the config packet and draws from a key frame on", async () => {
  const { scope, player, heard, feed } = playing();
  const canvas = surface();
  player.attach(canvas);
  // A delta before any key frame is nothing to decode.
  await feed(message(sessionMessage(720, 1600)), configured(), delta(1));
  assert.deepEqual(scope.asked, [{ codec: "avc1.42c02a", optimizeForLatency: true }]);
  const [decoder] = scope.made;
  // No description: the decoder takes Annex B.
  assert.deepEqual(decoder.configured, {
    codec: "avc1.42c02a",
    optimizeForLatency: true,
  });
  assert.equal(decoder.decoded.length, 0);
  await feed(key(2), delta(3));
  assert.deepEqual(
    decoder.decoded.map((chunk) => [chunk.type, chunk.timestamp]),
    [
      ["key", 2000],
      ["delta", 3000],
    ],
  );
  // The key frame carries the parameter sets in front of it.
  assert.deepEqual(
    Buffer.from(decoder.decoded[0].data),
    Buffer.concat([config, hex("0000000165 02")]),
  );
  assert.deepEqual(Buffer.from(decoder.decoded[1].data), hex("0000000161 03"));
  // The canvas takes the frame's size, and every frame is drawn and released.
  assert.deepEqual([canvas.width, canvas.height], [720, 1600]);
  assert.deepEqual(canvas.drawn, [2000, 3000]);
  assert.ok(scope.frames.every((frame) => frame.closed));
  // The view hears of the first frame once, with its size.
  assert.deepEqual(heard.frames, [{ width: 720, height: 1600 }]);
  assert.equal(heard.errors, 0);
  // The same config again (the encoder restarted for a joiner): the decoder stays.
  await feed(configured(), key(4));
  assert.equal(scope.made.length, 1);
  assert.equal(decoder.decoded.length, 3);
  // Another config: a new decoder, which waits for its key frame.
  const other = message(
    packetMessage(VIDEO.config, 0n, hex("00000001 6764001f 00000001 68ee")),
  );
  await feed(other, delta(5), key(6));
  assert.equal(scope.made.length, 2);
  assert.equal(decoder.state, "closed");
  assert.deepEqual(
    scope.made[1].decoded.map((chunk) => chunk.type),
    ["key"],
  );
});

test("a frame decoded before the canvas is there is drawn once it is", async () => {
  const { scope, player, heard, feed } = playing();
  await feed(configured(), key(1), delta(2));
  // The view hears of the frame, which makes it render its canvas.
  assert.deepEqual(heard.frames, [{ width: 720, height: 1600 }]);
  // Only the newest is kept meanwhile.
  assert.deepEqual(
    scope.frames.map((frame) => frame.closed),
    [true, false],
  );
  const canvas = surface();
  player.attach(canvas);
  assert.deepEqual(canvas.drawn, [2000]);
  assert.ok(scope.frames.every((frame) => frame.closed));
});

test("a stream the page cannot decode, and a decoder that fails, are reported once", async () => {
  const unsupported = playing({ supported: false });
  await unsupported.feed(configured(), key(1));
  assert.equal(unsupported.heard.errors, 1);
  assert.equal(unsupported.scope.made.length, 0);
  // Nothing more is decoded afterwards.
  await unsupported.feed(configured(), key(2));
  assert.equal(unsupported.heard.errors, 1);

  // The decoder reports an error later (its `error` callback).
  const broken = playing();
  await broken.feed(configured(), key(1));
  broken.scope.made[0].init.error(Error("decode failed"));
  assert.equal(broken.heard.errors, 1);
  assert.equal(broken.scope.made[0].state, "closed");
  await broken.feed(key(2));
  assert.equal(broken.scope.made[0].decoded.length, 1);
  assert.equal(broken.heard.errors, 1);

  // `decode` throws (a chunk the decoder refuses), and a config without an SPS.
  const thrown = playing();
  thrown.scope.fail = "bad chunk";
  await thrown.feed(configured(), key(1));
  assert.equal(thrown.heard.errors, 1);
  const noSps = playing();
  await noSps.feed(message(packetMessage(VIDEO.config, 0n, hex("00000001 68ce01a8"))));
  assert.equal(noSps.heard.errors, 1);
});

test("a decoder that falls behind skips to the next key frame and says so", async () => {
  const { scope, heard, feed } = playing();
  await feed(configured(), key(1), delta(2));
  scope.queue = 61;
  await feed(delta(3), delta(4));
  assert.equal(scope.made[0].decoded.length, 2);
  // One request, not one per skipped frame.
  assert.equal(heard.stalls, 1);
  // Deltas are skipped until the key frame it asked for.
  scope.queue = 0;
  await feed(delta(5));
  assert.equal(scope.made[0].decoded.length, 2);
  await feed(key(6), delta(7));
  assert.equal(scope.made[0].decoded.length, 4);
  assert.equal(heard.stalls, 1);
});

test("a reset forgets the stream, and a closed player decodes nothing", async () => {
  const { scope, player, heard, feed } = playing();
  player.attach(surface());
  await feed(configured(), key(1));
  player.reset();
  assert.equal(scope.made[0].state, "closed");
  // The next run starts with its own config and key frame, and is announced anew.
  await feed(delta(2), configured(), delta(3), key(4));
  assert.equal(scope.made.length, 2);
  assert.deepEqual(
    scope.made[1].decoded.map((chunk) => chunk.type),
    ["key"],
  );
  assert.equal(heard.frames.length, 2);
  player.close();
  await feed(key(5));
  assert.equal(scope.made[1].decoded.length, 1);
  assert.equal(scope.made[1].state, "closed");
  assert.equal(heard.errors, 0);
});

test("a reset while the decoder's support is asked leaves no decoder of the earlier stream", async () => {
  const { scope, player, heard } = playing();
  player.attach(surface());
  // The answer to isConfigSupported is held back.
  let answer;
  scope.VideoDecoder.isConfigSupported = (init) => {
    scope.asked.push(init);
    return new Promise((resolve) => (answer = () => resolve({ supported: true })));
  };
  player.push(configured());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scope.asked.length, 1);
  // The device stopped meanwhile: what comes next is a new stream.
  player.reset();
  answer();
  await player.work;
  assert.deepEqual(scope.made, []);
  assert.equal(player.config, null);
  // Its key frame is not decoded with the earlier stream's parameters.
  player.push(key(1));
  await player.work;
  assert.deepEqual(scope.made, []);
  assert.deepEqual(heard, { frames: [], errors: 0, stalls: 0 });
  // The new stream's own config and key frame play.
  scope.VideoDecoder.isConfigSupported = async () => ({ supported: true });
  player.push(configured());
  player.push(key(2));
  await player.work;
  assert.equal(scope.made.length, 1);
  assert.deepEqual(
    scope.made[0].decoded.map((chunk) => chunk.timestamp),
    [2000],
  );
});

test("a player that waits for a key frame asks again until one came", async () => {
  const { scope, player, heard, feed } = playing();
  // The page's timers, driven by hand.
  const timers = [];
  scope.setTimeout = (callback, ms) => timers.push({ callback, ms }) - 1;
  scope.clearTimeout = (id) => (timers[id] = null);
  const fire = () => timers.splice(0).forEach((timer) => timer?.callback());
  player.attach(surface());
  await feed(configured(), key(1));
  scope.queue = 61;
  await feed(delta(2));
  assert.equal(heard.stalls, 1);
  assert.deepEqual(
    timers.map((timer) => timer.ms),
    [STALL_RETRY_MS],
  );
  assert.equal(STALL_RETRY_MS, 2000);
  // The server did not grant the request (it bounds them without a word): the
  // player asks again, and again.
  fire();
  assert.equal(heard.stalls, 2);
  fire();
  assert.equal(heard.stalls, 3);
  // The key frame came: nothing more is asked.
  scope.queue = 0;
  await feed(key(3));
  fire();
  assert.equal(heard.stalls, 3);
  assert.equal(timers.filter(Boolean).length, 0);
  // A reset and a close end the asking as well.
  scope.queue = 61;
  await feed(delta(4));
  assert.equal(heard.stalls, 4);
  player.reset();
  fire();
  assert.equal(heard.stalls, 4);
});
