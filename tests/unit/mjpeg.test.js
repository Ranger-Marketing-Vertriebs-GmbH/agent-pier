import test from "node:test";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import {
  MAX_FRAME_BYTES,
  latestFrameSender,
  parseMjpeg,
  readFrames,
} from "../../server/features/device-bridges/protocol/mjpeg.js";
import { muxPair, pattern, ticks } from "../helpers/device-bridge-link.js";

// WebDriverAgent's MJPEG stream as the bridge reads it, and the frames it sends to
// AgentPier on an `ios` channel (protocol/mjpeg.js).

// One part as WDA writes it (checked against WDA 16.15.3 on a simulator).
const part = (jpeg) =>
  Buffer.concat([
    Buffer.from(
      `--BoundaryString\r\nContent-type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
    ),
    jpeg,
    Buffer.from("\r\n\r\n"),
  ]);
const jpeg = (n, size = 32) =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), pattern(n, size), Buffer.from([0xff, 0xd9])]);

function parsed(chunks, options) {
  const frames = [];
  const parser = parseMjpeg((frame) => frames.push(frame), options);
  for (const chunk of chunks) parser.write(chunk);
  parser.end();
  return new Promise((resolve, reject) => {
    parser.once("finish", () => resolve(frames));
    parser.once("error", reject);
  });
}

test("parseMjpeg yields each JPEG of WDA's multipart stream", async () => {
  const frames = [jpeg(1), jpeg(2, 70_000), jpeg(3)];
  const got = await parsed([Buffer.concat(frames.map(part))]);
  assert.deepEqual(got, frames);
});

test("a part without Content-Length is read up to the next boundary", async () => {
  const bare = Buffer.concat([
    Buffer.from("--BoundaryString\r\nContent-type: image/jpeg\r\n\r\n"),
    jpeg(7),
    Buffer.from("\r\n"),
  ]);
  const got = await parsed([Buffer.concat([bare, part(jpeg(8))])]);
  assert.deepEqual(got, [jpeg(7), jpeg(8)]);
});

test("a part over the limit is dropped and the next one kept", async () => {
  const big = jpeg(1, 5000);
  const got = await parsed([Buffer.concat([part(big), part(jpeg(2))])], {
    maxBytes: 1000,
  });
  assert.deepEqual(got, [jpeg(2)]);
  assert.equal(MAX_FRAME_BYTES, 4 << 20);
});

test("a stream that is not multipart yields nothing and does not grow without end", async () => {
  const got = await parsed([Buffer.alloc(200_000, 0x41)]);
  assert.deepEqual(got, []);
});

test("readFrames gives back the frames latestFrameSender wrote", async () => {
  const frames = [jpeg(1), jpeg(2, 100_000), jpeg(3)];
  const out = [];
  const reader = readFrames((frame) => out.push(frame));
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      // Split every write to exercise the reader's own reassembly.
      for (let i = 0; i < chunk.length; i += 7000)
        reader.write(chunk.subarray(i, i + 7000));
      callback();
    },
  });
  const sender = latestFrameSender(sink);
  for (const frame of frames) {
    sender.push(frame);
    await ticks(2);
  }
  assert.deepEqual(out, frames);
});

test("with a stalled consumer only the newest frame is sent when credit returns", async () => {
  let accept;
  const accepted = new Promise((resolve) => (accept = resolve));
  const { server } = muxPair({
    onOpen: (channel) => accept(channel),
  });
  const opening = server.open("ios", { op: "video" });
  const bridgeSide = await accepted;
  const channel = await opening;
  const sender = latestFrameSender(bridgeSide.stream(0));
  // Frames of 100 KB: the 256 KiB window takes two and part of a third before
  // AgentPier reads.
  for (let n = 1; n <= 10; n++) {
    sender.push(jpeg(n, 100_000));
    await ticks(3);
  }
  const got = [];
  const reader = readFrames((frame) => got.push(frame));
  channel.stream(0).pipe(reader);
  await ticks(40);
  const numbers = got.map((frame) =>
    [...Array(10)].findIndex((_, i) => frame.equals(jpeg(i + 1, 100_000))),
  );
  // Frames 1 to 3 were on the wire already; of those that waited, only the newest
  // (10) is sent.
  assert.deepEqual(numbers, [0, 1, 2, 9]);
  sender.close();
  channel.close();
});
