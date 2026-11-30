import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { check } from "../helpers/property.js";
import { LIMITS } from "../../server/features/device-bridges/protocol/constants.js";
import { collect, muxPair, pattern, ticks } from "../helpers/device-bridge-link.js";

const KiB = 1024;
const write = fc.record({
  kind: fc.constant("write"),
  channel: fc.integer({ min: 0, max: 7 }),
  // Server to client on stdout or stderr, or client to server on stdin.
  stream: fc.constantFrom(0, 1, 2),
  size: fc.oneof(
    fc.integer({ min: 0, max: 2 * KiB }),
    fc.integer({ min: 1, max: 300 * KiB }),
  ),
});
const reader = fc.record({
  kind: fc.constantFrom("pause", "resume"),
  channel: fc.integer({ min: 0, max: 7 }),
  stream: fc.constantFrom(0, 1, 2),
});
const wait = fc.record({
  kind: fc.constant("tick"),
  count: fc.integer({ min: 1, max: 30 }),
});
const script = fc.record({
  channels: fc.integer({ min: 1, max: 8 }),
  steps: fc.array(fc.oneof({ weight: 3, arbitrary: write }, reader, wait), {
    maxLength: 40,
  }),
});

// stdin (stream 2) flows from the opener to the acceptor; 0 and 1 the other way.
const writerOf = (pair, n, stream) => (stream === 2 ? pair.opened[n] : pair.accepted[n]);
const readerOf = (pair, n, stream) => (stream === 2 ? pair.accepted[n] : pair.opened[n]);

async function openChannels(count) {
  const accepted = [];
  const link = muxPair({ onOpen: (channel, message) => (accepted[message.n] = channel) });
  const opened = [];
  for (let n = 0; n < count; n++) opened.push(await link.server.open("exec", { n }));
  return { ...link, opened, accepted };
}

test("bytes arrive in order and complete for any interleaving of writes and reads on up to 8 channels", async () => {
  await check(
    fc.asyncProperty(script, async ({ channels, steps }) => {
      const pair = await openChannels(channels);
      const expected = new Map();
      const received = new Map();
      const key = (n, stream) => `${n}:${stream}`;
      for (let n = 0; n < channels; n++)
        for (const stream of [0, 1, 2]) {
          const readable = readerOf(pair, n, stream).stream(stream);
          readable.pause();
          expected.set(key(n, stream), []);
          received.set(key(n, stream), collect(readable));
          // collect() starts the flow; start every reader paused.
          readable.pause();
        }
      let seed = 1;
      for (const step of steps) {
        const n = step.channel % channels;
        if (step.kind === "tick") await ticks(step.count);
        else if (step.kind === "write") {
          const bytes = pattern(seed++, step.size);
          expected.get(key(n, step.stream)).push(bytes);
          writerOf(pair, n, step.stream).stream(step.stream).write(bytes);
        } else {
          const readable = readerOf(pair, n, step.stream).stream(step.stream);
          if (step.kind === "pause") readable.pause();
          else readable.resume();
        }
      }
      for (let n = 0; n < channels; n++)
        for (const stream of [0, 1, 2]) {
          readerOf(pair, n, stream).stream(stream).resume();
          writerOf(pair, n, stream).end(stream);
        }
      for (const [k, chunks] of expected) {
        const got = await received.get(k);
        assert.ok(Buffer.concat(chunks).equals(got), `stream ${k} differs`);
      }
      assert.deepEqual(pair.ledger.violations, []);
      pair.server.close();
      pair.client.close();
    }),
    { numRuns: 40 },
  );
});

test("a stalled channel never blocks the others or the control messages, and credit never goes negative", async () => {
  const sha = "c".repeat(64);
  await check(
    fc.asyncProperty(
      fc.array(
        fc.record({
          stalled: fc.boolean(),
          size: fc.integer({ min: 1, max: 900 * KiB }),
        }),
        { minLength: 2, maxLength: 8 },
      ),
      async (plan) => {
        if (!plan.some((entry) => entry.stalled)) plan[0].stalled = true;
        const pair = await openChannels(plan.length);
        pair.client.onMessage("blob.has", () => ({ has: true }));
        const moving = [];
        plan.forEach((entry, n) => {
          const bytes = pattern(n + 1, entry.size);
          if (entry.stalled) pair.opened[n].stream(2).write(bytes);
          else {
            moving.push(
              collect(pair.accepted[n].stream(2)).then((got) =>
                assert.ok(bytes.equals(got), `channel ${n} differs`),
              ),
            );
            pair.opened[n].stream(2).end(bytes);
          }
        });
        const answers = Array.from({ length: 3 }, () =>
          pair.server.request({ t: "blob.has", sha256: sha }, { timeoutMs: 5000 }),
        );
        await Promise.all(moving);
        for (const answer of answers) assert.deepEqual(await answer, { has: true });
        // A stalled channel fills exactly its window, no more, and stays there.
        const inFlight = () =>
          plan.every(
            (entry, n) =>
              !entry.stalled ||
              pair.ledger.sentBytes("server", pair.opened[n].id, 2) ===
                Math.min(entry.size, LIMITS.windowBytes),
          );
        // Data that finds the socket above its high-water mark waits for the
        // scheduler's drain poll, a DRAIN_POLL_MS timer, so the wait is bounded in
        // time: a fast event loop turns 2000 times before that timer fires.
        const deadline = Date.now() + 2000;
        while (!inFlight() && Date.now() < deadline) await ticks();
        await ticks(10);
        assert.ok(inFlight(), "a stalled channel did not fill its window exactly");
        assert.equal(
          pair.ledger.credits.filter((c) =>
            plan.some((entry, n) => entry.stalled && pair.opened[n].id === c.ch),
          ).length,
          0,
        );
        assert.deepEqual(pair.ledger.violations, []);
        pair.server.close();
        pair.client.close();
      },
    ),
    { numRuns: 25 },
  );
});
