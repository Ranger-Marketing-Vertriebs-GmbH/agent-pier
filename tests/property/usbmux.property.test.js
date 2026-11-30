import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { check } from "../helpers/property.js";
import {
  encodeMessage,
  messageReader,
  networkOrder,
} from "../../server/features/device-bridges/client/ios/usbmux.js";
import { parseXmlPlist } from "../../server/features/device-bridges/client/ios/plist-xml.js";

// usbmuxd's answers reach the bridge in chunks of any size (client/ios/usbmux.js);
// every message must come out whole, in order, whatever the cut.
const body = fc.record({
  MessageType: fc.constantFrom("Result", "Attached", "Connect"),
  Number: fc.integer({ min: 0, max: 10 }),
  Text: fc.string({ maxLength: 300 }).map((text) => text.replace(/[^\x20-\x7e]/g, "")),
});
const cuts = fc.array(fc.integer({ min: 1, max: 600 }), { minLength: 1, maxLength: 40 });

function chunked(bytes, sizes) {
  const chunks = [];
  for (let at = 0, i = 0; at < bytes.length; i++) {
    const size = sizes[i % sizes.length];
    chunks.push(bytes.subarray(at, at + size));
    at += size;
  }
  return chunks;
}

test("the header parser yields each message whole for any chunking", () => {
  check(
    fc.property(
      fc.array(fc.tuple(body, fc.integer({ min: 0, max: 2 ** 32 - 1 })), {
        minLength: 1,
        maxLength: 6,
      }),
      cuts,
      (messages, sizes) => {
        const stream = Buffer.concat(
          messages.map(([value, tag]) => encodeMessage(value, tag)),
        );
        const got = [];
        const reader = messageReader(({ tag, xml }) =>
          got.push([parseXmlPlist(xml), tag]),
        );
        for (const chunk of chunked(stream, sizes)) reader.push(chunk);
        assert.deepEqual(
          got,
          messages.map(([value, tag]) => [{ ...value }, tag]),
        );
        assert.equal(reader.rest().length, 0);
      },
    ),
  );
});

test("a port's bytes are swapped and swapped back", () => {
  check(
    fc.property(fc.integer({ min: 1, max: 65535 }), (port) => {
      assert.equal(networkOrder(networkOrder(port)), port);
      const be = Buffer.alloc(2);
      be.writeUInt16BE(port);
      assert.equal(networkOrder(port), be.readUInt16LE());
    }),
  );
});
