import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { createHash } from "node:crypto";
import { adbChannels } from "../../server/features/device-bridges/client/adb-channels.js";
import { BlobCache } from "../../server/features/device-bridges/client/blob-cache.js";

// Uploads a device bridge takes at once (client/adb-channels.js): two, and never
// more bytes than its cache holds; staging folders of an earlier run go at start.
function channel() {
  const input = new PassThrough();
  let closedWith;
  let close;
  const closed = new Promise((resolve) => (close = resolve));
  return {
    kind: "upload",
    input,
    stream: () => input,
    exits: [],
    exitWith(value) {
      this.exits.push(value);
      return Promise.resolve();
    },
    close(code) {
      closedWith = code;
      close();
    },
    closed,
    get closedWith() {
      return closedWith;
    },
  };
}
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("at most two uploads at once, never more bytes than the cache holds, and old staging folders go", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-uploads-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "run", "left-over"), { recursive: true });
  const cache = new BlobCache({ dir: path.join(dir, "blobs"), capBytes: 1000 });
  const channels = adbChannels({ adb: "/x", env: {}, server: null, cache, tracker: {} });
  assert.equal(fs.existsSync(path.join(dir, "run")), false);
  const bytes = Buffer.alloc(400, 1);
  const first = channel();
  const second = channel();
  channels.open(first, { sha256: sha(bytes), size: 400 });
  channels.open(second, { sha256: sha(Buffer.alloc(400, 2)), size: 400 });
  assert.throws(() => channels.open(channel(), { sha256: sha(bytes), size: 1 }), {
    code: "DEVICE_BRIDGE_BUSY",
  });
  first.input.end(bytes);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(first.exits, [{ code: 0 }]);
  // One slot is free again, but 400 + 700 bytes are more than the cache holds.
  assert.throws(() => channels.open(channel(), { sha256: sha(bytes), size: 700 }), {
    code: "DEVICE_BRIDGE_BLOB_TOO_LARGE",
  });
  const third = channel();
  channels.open(third, { sha256: sha(Buffer.alloc(100, 3)), size: 100 });
  second.input.end(Buffer.alloc(10));
  await second.closed;
  assert.equal(second.closedWith, "DEVICE_BRIDGE_BLOB_INVALID");
  third.input.end(Buffer.alloc(100, 3));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(third.exits, [{ code: 0 }]);
});

// Node 26 destroys a stream that a `for await` read to its end; a channel's
// stream that is destroyed closes its channel without a code, ahead of the
// upload's answer. That failed every first push and install on a bridge with
// Node 26 (DEVICE_BRIDGE_CHANNEL_CLOSED) while the blob itself was kept.
test("writing a blob reads the channel's stream without destroying it", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-blob-read-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cache = new BlobCache({ dir: path.join(dir, "blobs") });
  const { Duplex } = await import("node:stream");
  let destroyed = false;
  const stream = new Duplex({
    allowHalfOpen: true,
    readableHighWaterMark: 0,
    read() {},
    write(_chunk, _encoding, callback) {
      callback();
    },
    destroy(error, callback) {
      destroyed = true;
      callback(error);
    },
  });
  const bytes = Buffer.from("thirty-five bytes of a small note.\n");
  setImmediate(() => {
    stream.push(bytes);
    stream.push(null);
  });
  await cache.write(sha(bytes), bytes.length, stream);
  assert.equal(destroyed, false);
  assert.equal(cache.has(sha(bytes)), true);
});
