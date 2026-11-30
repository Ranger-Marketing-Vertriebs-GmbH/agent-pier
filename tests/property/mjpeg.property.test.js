import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { check } from "../helpers/property.js";
import {
  parseMjpeg,
  readFrames,
} from "../../server/features/device-bridges/protocol/mjpeg.js";

// WDA's multipart stream reaches the bridge in chunks of any size; every frame must
// come out whole, in order, whatever the cut.
const jpeg = fc
  .uint8Array({ minLength: 0, maxLength: 3000 })
  .map((bytes) =>
    Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      Buffer.from(bytes),
      Buffer.from([0xff, 0xd9]),
    ]),
  );
const part = (frame, withLength) =>
  Buffer.concat([
    Buffer.from(
      withLength
        ? `--BoundaryString\r\nContent-type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`
        : "--BoundaryString\r\nContent-type: image/jpeg\r\n\r\n",
    ),
    frame,
    Buffer.from(withLength ? "\r\n\r\n" : "\r\n"),
  ]);
const cuts = fc.array(fc.integer({ min: 1, max: 5000 }), { minLength: 1, maxLength: 40 });

function chunked(bytes, sizes) {
  const chunks = [];
  for (let at = 0, i = 0; at < bytes.length; i++) {
    const size = sizes[i % sizes.length];
    chunks.push(bytes.subarray(at, at + size));
    at += size;
  }
  return chunks;
}

test("parseMjpeg yields every frame whole for any chunking", () => {
  check(
    fc.property(
      fc.array(jpeg, { minLength: 1, maxLength: 8 }),
      cuts,
      fc.boolean(),
      (frames, sizes, withLength) => {
        // Without Content-Length a part ends at the next boundary, so a frame that
        // holds the boundary itself cannot be told apart; WDA always sends the length.
        const stream = Buffer.concat(frames.map((frame) => part(frame, withLength)));
        const got = [];
        const parser = parseMjpeg((frame) => got.push(frame));
        for (const chunk of chunked(stream, sizes)) parser.write(chunk);
        // Without Content-Length the last frame ends with the stream's next part.
        if (!withLength)
          for (const chunk of chunked(part(Buffer.alloc(0), false), sizes))
            parser.write(chunk);
        assert.deepEqual(
          got.filter((frame) => frame.length),
          frames.filter((frame) => frame.length),
        );
      },
    ),
  );
});

test("readFrames yields every length-prefixed frame whole for any chunking", () => {
  check(
    fc.property(fc.array(jpeg, { minLength: 1, maxLength: 8 }), cuts, (frames, sizes) => {
      const stream = Buffer.concat(
        frames.flatMap((frame) => {
          const length = Buffer.alloc(4);
          length.writeUInt32BE(frame.length);
          return [length, frame];
        }),
      );
      const got = [];
      const reader = readFrames((frame) => got.push(frame));
      for (const chunk of chunked(stream, sizes)) reader.write(chunk);
      assert.deepEqual(got, frames);
    }),
  );
});
