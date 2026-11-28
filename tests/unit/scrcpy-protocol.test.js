import test from "node:test";
import assert from "node:assert/strict";
import {
  DeviceMessageParser,
  KEY,
  KEYCODES,
  MAX_CLIPBOARD_BYTES,
  MAX_PACKET_BYTES,
  SCRCPY_REMOTE,
  SCRCPY_VERSION,
  TOUCH,
  VideoParser,
  getClipboardMessage,
  keyMessage,
  newScid,
  resetVideoMessage,
  serverCommand,
  setClipboardMessage,
  socketName,
  touchMessage,
  utf8,
} from "../../server/features/devices/scrcpy-protocol.js";
import { androidManifest } from "../../server/features/devices/android-manifest.js";
import { KEYS } from "../../server/features/devices/device-input.js";

// The wire format of scrcpy's server (scrcpy-protocol.js) against bytes a real
// server 5.0.1 sent and accepted on the pinned emulator (720 x 1600, 2026-11-28).
const hex = (text) => Buffer.from(text.replace(/\s+/g, ""), "hex");
const name = Buffer.concat([Buffer.from("sdk_gphone64_arm64"), Buffer.alloc(64 - 18)]);
const session = hex("80000000 000002d0 00000640");
const config = hex(
  "00000001 6742c02a 8d680b40 c9a42020 2020f088 46a00000 000168ce 01a835c8",
);
const configHead = hex("4000000000000000 00000020");
// The first key frame and the frame after it, as observed; their payloads are cut
// to a few bytes here and the sizes in the headers with them.
const keyHead = hex("200000000362082d 00000008");
const keyData = hex("0000000165b80004");
const deltaHead = hex("0000000003638ecd 00000008");
const deltaData = hex("0000000161e00020");
const videoStream = Buffer.concat([
  Buffer.from([0]),
  name,
  Buffer.from("h264"),
  session,
  configHead,
  config,
  keyHead,
  keyData,
  deltaHead,
  deltaData,
]);
const videoEvents = [
  { type: "device", name: "sdk_gphone64_arm64" },
  { type: "codec", id: "h264" },
  { type: "session", width: 720, height: 1600 },
  { type: "config", data: config },
  { type: "frame", key: true, pts: 56756269n, data: keyData },
  { type: "frame", key: false, pts: 56856269n, data: deltaData },
];

test("the version, the file on the device and the pin are one unit", () => {
  assert.equal(SCRCPY_VERSION, androidManifest.scrcpy.version);
  assert.equal(SCRCPY_REMOTE, "/data/local/tmp/agentpier-scrcpy-server.jar");
});

test("the server is started with exactly the options that were verified", () => {
  assert.equal(
    serverCommand({ scid: 0x474dd082, video: true }),
    "CLASSPATH=/data/local/tmp/agentpier-scrcpy-server.jar app_process / " +
      "com.genymobile.scrcpy.Server 5.0.1 scid=474dd082 log_level=info " +
      "tunnel_forward=true audio=false control=true cleanup=false power_on=false " +
      "clipboard_autosync=false video_codec=h264 video_bit_rate=4000000 max_fps=30",
  );
  assert.equal(
    serverCommand({ scid: 0xa11, video: false }),
    "CLASSPATH=/data/local/tmp/agentpier-scrcpy-server.jar app_process / " +
      "com.genymobile.scrcpy.Server 5.0.1 scid=a11 log_level=info " +
      "tunnel_forward=true audio=false control=true cleanup=false power_on=false " +
      "clipboard_autosync=false video=false",
  );
  // Never the options that change the device or the picture.
  for (const video of [true, false])
    assert.doesNotMatch(
      serverCommand({ scid: 1, video }),
      /stay_awake|max_size|cleanup=true|power_on=true/,
    );
  for (const scid of [0, -1, 0x80000000, 1.5, "1", null])
    assert.throws(() => serverCommand({ scid, video: true }), TypeError);
});

test("a server id is 31 bits and names its socket with eight hex digits", () => {
  assert.equal(socketName(0x0a11ce01), "scrcpy_0a11ce01");
  assert.equal(socketName(1), "scrcpy_00000001");
  assert.equal(socketName(0x7fffffff), "scrcpy_7fffffff");
  const asked = [];
  assert.equal(
    newScid((from, to) => {
      asked.push([from, to]);
      return 77;
    }),
    77,
  );
  assert.deepEqual(asked, [[1, 0x7fffffff]]);
  for (let n = 0; n < 50; n++) {
    const scid = newScid();
    assert.ok(Number.isInteger(scid) && scid >= 1 && scid < 0x7fffffff);
  }
});

test("a touch is 32 bytes with the session's size, and no pressure on up", () => {
  const screen = { width: 720, height: 1600 };
  assert.deepEqual(
    touchMessage(TOUCH.down, 360, 1200, screen),
    hex("02 00 0000000000000000 00000168 000004b0 02d0 0640 ffff 00000000 00000000"),
  );
  assert.deepEqual(
    touchMessage(TOUCH.move, 0, 1599, screen),
    hex("02 02 0000000000000000 00000000 0000063f 02d0 0640 ffff 00000000 00000000"),
  );
  assert.deepEqual(
    touchMessage(TOUCH.up, 719, 0, screen),
    hex("02 01 0000000000000000 000002cf 00000000 02d0 0640 0000 00000000 00000000"),
  );
});

test("a key is 14 bytes, and every key of the tools has its Android code", () => {
  assert.deepEqual(keyMessage(KEY.down, 66), hex("00 00 00000042 00000000 00000000"));
  assert.deepEqual(keyMessage(KEY.up, 187), hex("00 01 000000bb 00000000 00000000"));
  assert.deepEqual(Object.keys(KEYCODES), Object.keys(KEYS));
  // android.view.KeyEvent's constants.
  assert.deepEqual(
    Object.fromEntries(Object.entries(KEYCODES).map(([key, code]) => [KEYS[key], code])),
    {
      KEYCODE_BACK: 4,
      KEYCODE_HOME: 3,
      KEYCODE_ENTER: 66,
      KEYCODE_TAB: 61,
      KEYCODE_DEL: 67,
      KEYCODE_APP_SWITCH: 187,
      KEYCODE_MENU: 82,
      KEYCODE_POWER: 26,
      KEYCODE_VOLUME_UP: 24,
      KEYCODE_VOLUME_DOWN: 25,
      KEYCODE_DPAD_UP: 19,
      KEYCODE_DPAD_DOWN: 20,
      KEYCODE_DPAD_LEFT: 21,
      KEYCODE_DPAD_RIGHT: 22,
      KEYCODE_DPAD_CENTER: 23,
      KEYCODE_ESCAPE: 111,
      KEYCODE_SEARCH: 84,
    },
  );
});

test("the clipboard messages carry sequence, paste flag and UTF-8", () => {
  // The message the real server acknowledged with 01 0000000000000042.
  assert.deepEqual(
    setClipboardMessage("x", { sequence: 0x42n }),
    hex("09 0000000000000042 00 00000001 78"),
  );
  assert.deepEqual(
    setClipboardMessage("Köln 😀", { paste: true, sequence: 7 }),
    hex("09 0000000000000007 01 0000000a 4bc3b66c6e20f09f9880"),
  );
  assert.deepEqual(setClipboardMessage(""), hex("09 0000000000000000 00 00000000"));
  assert.deepEqual(getClipboardMessage(), hex("0800"));
  assert.deepEqual(resetVideoMessage(), hex("11"));
  // A text beyond the server's message bound is cut at a character, never inside.
  const long = setClipboardMessage("ä".repeat(140000), { sequence: 1 });
  assert.equal(long.readUInt32BE(10), MAX_CLIPBOARD_BYTES);
  assert.equal(long.length, 14 + MAX_CLIPBOARD_BYTES);
  assert.equal(long.subarray(14).toString("utf8"), "ä".repeat(MAX_CLIPBOARD_BYTES / 2));
  assert.deepEqual(utf8("a😀b", 3), Buffer.from("a"));
  assert.deepEqual(utf8("a😀b", 5), Buffer.from("a😀"));
  assert.deepEqual(utf8("aäb", 2), Buffer.from("a"));
  assert.deepEqual(utf8("abc", 9), Buffer.from("abc"));
});

test("the video socket parses to device, codec, session, config and frames", () => {
  assert.deepEqual(new VideoParser().push(videoStream), videoEvents);
  // Whatever the chunking: byte by byte, and cut at every position.
  const single = new VideoParser();
  const events = [];
  for (const byte of videoStream) events.push(...single.push(Buffer.from([byte])));
  assert.deepEqual(events, videoEvents);
  for (let cut = 0; cut <= videoStream.length; cut += 7) {
    const parser = new VideoParser();
    assert.deepEqual(
      [
        ...parser.push(videoStream.subarray(0, cut)),
        ...parser.push(videoStream.subarray(cut)),
      ],
      videoEvents,
    );
  }
  // What a parser handed out is a copy: the next chunk does not change it.
  const parser = new VideoParser();
  const chunk = Buffer.from(videoStream);
  const [, , , configEvent] = parser.push(chunk);
  chunk.fill(0xff);
  assert.deepEqual(configEvent.data, config);
  // A socket that is not the first has no dummy byte and no name.
  assert.deepEqual(
    new VideoParser({ meta: false }).push(videoStream.subarray(65)),
    videoEvents.slice(1),
  );
  // A session sent again (the capture restarted) and the largest PTS.
  const again = new VideoParser({ meta: false });
  assert.deepEqual(
    again.push(
      Buffer.concat([
        Buffer.from("h264"),
        hex("80000000 00000640 000002d0"),
        hex("1fffffffffffffff 00000001 aa"),
      ]),
    ),
    [
      { type: "codec", id: "h264" },
      { type: "session", width: 1600, height: 720 },
      { type: "frame", key: false, pts: (1n << 61n) - 1n, data: hex("aa") },
    ],
  );
});

test("bytes that are not the protocol end the parser for good", () => {
  const refused = (bytes, options) => {
    const parser = new VideoParser(options);
    assert.throws(() => parser.push(bytes), { code: "SCRCPY_PROTOCOL" });
    // Nothing after them is parsed.
    assert.throws(() => parser.push(videoStream), { code: "SCRCPY_PROTOCOL" });
  };
  refused(Buffer.from([1]));
  refused(Buffer.concat([Buffer.from([0]), name, Buffer.from("h265")]));
  const start = Buffer.from("h264");
  const sized = (size) => {
    const head = Buffer.alloc(12);
    head.writeUInt32BE(size, 8);
    return Buffer.concat([start, head]);
  };
  refused(sized(MAX_PACKET_BYTES + 1), { meta: false });
  refused(sized(0xffffffff), { meta: false });
  refused(sized(0), { meta: false });
  // The largest packet is taken: nothing is refused before its bytes are there.
  assert.deepEqual(new VideoParser({ meta: false }).push(sized(MAX_PACKET_BYTES)), [
    { type: "codec", id: "h264" },
  ]);
  for (const size of ["00000000 00000640", "000002d0 00000000", "00002001 00000640"])
    refused(Buffer.concat([start, hex(`80000000 ${size}`)]), { meta: false });
  assert.equal(MAX_PACKET_BYTES, 2 * 2 ** 20);
});

test("device messages parse to clipboard texts and acknowledgements", () => {
  const text = Buffer.from("Grüße 你好 😀");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(text.length);
  const stream = Buffer.concat([
    Buffer.from([0]),
    name,
    // The acknowledgement the real server sent for sequence 0x42.
    hex("01 0000000000000042"),
    Buffer.from([0]),
    length,
    text,
    // A UHID output is skipped.
    hex("02 0001 0002 abcd"),
    hex("00 00000000"),
    hex("01 ffffffffffffffff"),
  ]);
  const expected = [
    { type: "device", name: "sdk_gphone64_arm64" },
    { type: "ack", sequence: 0x42n },
    { type: "clipboard", text: "Grüße 你好 😀" },
    { type: "clipboard", text: "" },
    { type: "ack", sequence: 0xffffffffffffffffn },
  ];
  assert.deepEqual(new DeviceMessageParser({ meta: true }).push(stream), expected);
  const single = new DeviceMessageParser({ meta: true });
  const events = [];
  for (const byte of stream) events.push(...single.push(Buffer.from([byte])));
  assert.deepEqual(events, expected);
  // The control socket beside a video socket starts with messages at once.
  assert.deepEqual(new DeviceMessageParser().push(hex("01 0000000000000001")), [
    { type: "ack", sequence: 1n },
  ]);
  const unknown = new DeviceMessageParser();
  assert.throws(() => unknown.push(hex("07")), { code: "SCRCPY_PROTOCOL" });
  assert.throws(() => unknown.push(hex("01 0000000000000001")), {
    code: "SCRCPY_PROTOCOL",
  });
  // A clipboard larger than the server ever sends is not waited for.
  assert.throws(() => new DeviceMessageParser().push(hex("00 00040001")), {
    code: "SCRCPY_PROTOCOL",
  });
});
