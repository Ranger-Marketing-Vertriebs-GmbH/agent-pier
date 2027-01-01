import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { takeBack } from "../../server/features/chat/chat-delivery-return.js";
import { promptTextHash } from "../../server/features/chat/delivery-acceptance.js";

const pane = { width: 60, height: 6, cursorX: 2, cursorY: 2 };
const shown = (text) =>
  [
    "• Ran ls",
    "",
    `\x1b[1m›\x1b[0m ${text || "\x1b[2mAsk Codex to do anything\x1b[0m"}`,
    "",
    "  gpt-5.5 default · /tmp",
    "",
  ].join("\n");

// The receipts of two messages Codex holds behind its turn, and one it has taken.
function setup({ box = "first second", before = "", clears = true, screens = [] } = {}) {
  const folder = "/data/s1";
  const receipts = new Map(
    [
      ["first", "handed-off"],
      ["second", "handed-off"],
      ["taken", "accepted"],
    ].map(([name, status]) => [
      path.join(folder, name),
      { status, confirmation: "events", submittedAt: 1, hash: name, scope: "x" },
    ]),
  );
  const world = { raw: shown(box), cleared: 0, queued: [], withdrawn: [] };
  const delivery = {
    folder: () => folder,
    blockable: new Map([...receipts.keys()].map((file) => [file, path.basename(file)])),
    active: new Set(),
    read: (file) => receipts.get(file),
    write: () => {},
    withdrawAcceptance: (_id, file) => world.withdrawn.push(path.basename(file)),
    held: { front: (_id, jobs) => world.queued.push(...jobs) },
  };
  const take = (waiting) =>
    takeBack(delivery, {
      id: "s1",
      tx: {
        session: { id: "s1", tool: "codex" },
        raw: shown(before),
        screen: async () => {
          if (screens.length) world.raw = shown(screens.shift());
          return { raw: world.raw, pane };
        },
      },
      waiting: waiting.map(promptTextHash),
      clear: async () => {
        world.cleared += 1;
        if (clears) world.raw = shown("");
      },
      waitMs: 30,
      stepMs: 5,
    });
  return { world, take, receipts };
}

test("messages the CLI gave back are queued again, once, under their own ids", async () => {
  const { world, take } = setup();
  assert.equal(await take(["first", "second"]), true);
  assert.equal(world.cleared, 1);
  assert.deepEqual(
    world.queued.map(({ text, receipt }) => [text, receipt.status, receipt.returned]),
    [
      ["first", "pending", true],
      ["second", "pending", true],
    ],
  );
  assert.deepEqual(world.withdrawn, ["first", "second"]);
  // They are on their way: a second look finds nothing to take.
  assert.equal(await take(["first"]), false);
  assert.equal(world.queued.length, 2);
});

test("text that is not this chat's stays in the box, and nothing is sent", async () => {
  for (const waiting of [[], ["first", "typed in the terminal"], ["taken"]]) {
    const { world, take } = setup();
    assert.equal(await take(waiting), false);
    assert.deepEqual([world.cleared, world.queued], [0, []]);
  }
});

test("a draft already in the box is not taken for the messages", async () => {
  // Codex puts the messages in front of the draft a moment after the interrupt.
  const screens = ["my draft", "my draft", "first second my draft"];
  const late = setup({ before: "my draft", screens });
  assert.equal(await late.take(["first", "second"]), true);
  assert.deepEqual([late.world.cleared, screens.length], [1, 0]);
  const never = setup({ before: "the second", box: "the second" });
  assert.equal(await never.take(["first", "second"]), false);
  assert.deepEqual([never.world.cleared, never.world.queued], [0, []]);
});

test("without proof that the box was filled and then emptied nothing is resent", async () => {
  const empty = setup({ box: "" });
  assert.equal(await empty.take(["first"]), false);
  assert.equal(empty.world.cleared, 0);
  const stuck = setup({ clears: false });
  assert.equal(await stuck.take(["first"]), false);
  assert.deepEqual(stuck.world.queued, []);
  assert.equal(stuck.receipts.get("/data/s1/first").status, "handed-off");
});
