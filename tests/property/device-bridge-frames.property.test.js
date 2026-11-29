import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { check } from "../helpers/property.js";
import {
  decodeData,
  encodeControl,
  encodeData,
  parseControl,
} from "../../server/features/device-bridges/protocol/frames.js";

const channel = fc.integer({ min: 1, max: 2 ** 32 - 1 });
const stream = fc.constantFrom(0, 1, 2);
const payload = fc.oneof(
  fc.uint8Array({ minLength: 0, maxLength: 64 }),
  fc.uint8Array({ minLength: 65400, maxLength: 65536 }),
  fc.integer({ min: 0, max: 65536 }).map((size) => new Uint8Array(size).fill(size % 251)),
);

test("encodeData then decodeData round-trips", () => {
  check(
    fc.property(channel, stream, payload, (ch, n, bytes) => {
      const decoded = decodeData(encodeData(ch, n, Buffer.from(bytes)));
      assert.equal(decoded.channel, ch);
      assert.equal(decoded.stream, n);
      assert.ok(Buffer.from(bytes).equals(decoded.payload));
    }),
  );
});

test("any truncated frame or oversized payload is a protocol error, never a crash", () => {
  check(
    fc.property(fc.uint8Array({ minLength: 0, maxLength: 70000 }), (bytes) => {
      try {
        const decoded = decodeData(Buffer.from(bytes));
        assert.ok(bytes.length >= 5 && bytes.length <= 5 + 65536);
        assert.ok(decoded.channel >= 1 && [0, 1, 2].includes(decoded.stream));
      } catch (error) {
        assert.equal(error.code, "PROTOCOL");
      }
    }),
    { numRuns: 200 },
  );
});

test("parseControl answers any text with a message or a protocol error", () => {
  check(
    fc.property(
      fc.oneof(
        fc.string(),
        fc.json(),
        fc
          .record({
            t: fc.constantFrom("open", "credit", "exit", "close", "answer", "__proto__"),
            ch: fc.jsonValue(),
            stream: fc.jsonValue(),
            bytes: fc.jsonValue(),
            id: fc.jsonValue(),
          })
          .map((value) => JSON.stringify(value)),
      ),
      (text) => {
        try {
          const message = parseControl(text);
          assert.equal(typeof message.t, "string");
          assert.equal(parseControl(encodeControl(message)).t, message.t);
        } catch (error) {
          assert.equal(error.code, "PROTOCOL");
        }
      },
    ),
  );
});

test("credit and channel messages round-trip through encodeControl", () => {
  check(
    fc.property(channel, stream, fc.integer({ min: 1, max: 262144 }), (ch, n, bytes) => {
      const message = { t: "credit", ch, stream: n, bytes };
      assert.deepEqual(parseControl(encodeControl(message)), message);
    }),
  );
});
