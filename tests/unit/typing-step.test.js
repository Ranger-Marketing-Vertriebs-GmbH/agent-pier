import test from "node:test";
import assert from "node:assert/strict";
import { typingStep } from "../helpers/typing-step.js";

// A field of a device as the step sees it: `type()` runs the next of `calls`
// (each sets what the field holds, or throws), and `reads` may script what the
// reads after a call return one by one before the field's own content.
function field(calls) {
  const state = { held: "", prepared: 0, typed: 0, notes: [], steps: [], waits: 0 };
  const scripted = [];
  let now = 0;
  const step = (more = {}) =>
    typingStep({
      name: "a step",
      wanted: "hello",
      prepare: async () => {
        state.prepared++;
      },
      type: async () => calls[state.typed++]({ state, scripted }),
      read: async () => (scripted.length ? scripted.shift() : state.held),
      note: (text) => state.notes.push(text),
      onAttempt: (entry) => state.steps.push(entry),
      now: () => now,
      wait: async (ms) => {
        state.waits++;
        now += ms;
      },
      ...more,
    });
  return { state, step };
}
const uncertain = (detail) =>
  Object.assign(Error("DEVICE_TEXT_UNCERTAIN"), {
    code: "DEVICE_TEXT_UNCERTAIN",
    status: 409,
    detail,
  });
const typed = { typed: 5, via: "keys" };

test("a text that arrives in the first attempt is the step's answer", async () => {
  const f = field([
    ({ state }) => {
      state.held = "hello";
      return typed;
    },
  ]);
  assert.equal(await f.step(), typed);
  assert.deepEqual(f.state.steps, [{ name: "a step", attempt: 1 }]);
  assert.deepEqual(f.state.notes, ['typing step "a step": arrived in attempt 1']);
  assert.equal(f.state.prepared, 1);
});

test("a call that is answered as uncertain is typed again once the field rests", async () => {
  // The device did not take the first keys in time. Two of them still arrive
  // after the call ended; the step waits for the field to hold the same twice,
  // then focuses it anew and types again.
  const f = field([
    ({ scripted }) => {
      scripted.push("", "h", "he", "he");
      throw uncertain(
        "The first 0 of 5 characters were typed. Of the next 5, some may have arrived: the device did not take them in time.",
      );
    },
    ({ state }) => {
      state.held = "hello";
      return typed;
    },
  ]);
  const said = [];
  const answer = await f.step({
    evidence: async (error) => {
      said.push(error.code);
      return "device load 12.4";
    },
  });
  assert.equal(answer, typed);
  assert.deepEqual(f.state.steps, [{ name: "a step", attempt: 2 }]);
  // The field was read until it held the same twice, and only then focused anew.
  assert.equal(f.state.waits, 3);
  assert.equal(f.state.prepared, 2);
  assert.deepEqual(said, ["DEVICE_TEXT_UNCERTAIN"]);
  assert.match(
    f.state.notes[0],
    /^typing step "a step": attempt 1 was answered as uncertain \(The first 0 of 5 characters were typed\. .*\)\. The field holds 2 characters of 5; device load 12\.4$/,
  );
  assert.equal(f.state.notes[1], 'typing step "a step": arrived in attempt 2');
});

test("a text that was answered as typed and did not arrive is typed again", async () => {
  // Chrome selected what the bar held a moment after the first key: the first
  // character is gone, and the call cannot have seen it.
  const f = field([
    ({ state }) => {
      state.held = "ello";
      return typed;
    },
    ({ state }) => {
      state.held = "hello";
      return typed;
    },
  ]);
  assert.equal(await f.step({ describe: async () => "its line: 9 EditText" }), typed);
  assert.deepEqual(f.state.steps, [{ name: "a step", attempt: 2 }]);
  assert.equal(
    f.state.notes[0],
    'typing step "a step": attempt 1 did not arrive. The field holds 4 characters of 5, equal up to 0; its line: 9 EditText',
  );
});

test("any other refusal fails the step at once", async () => {
  const f = field([
    () => {
      throw Object.assign(Error("DEVICE_HELD"), { code: "DEVICE_HELD" });
    },
  ]);
  await assert.rejects(f.step(), { code: "DEVICE_HELD" });
  assert.equal(f.state.typed, 1);
  assert.deepEqual(f.state.notes, []);
});

test("a step none of whose attempts arrives fails, uncertain or not", async () => {
  const never = () => {
    throw uncertain("The first 0 of 5 characters were typed.");
  };
  const stalling = field([never, never, never, never]);
  await assert.rejects(stalling.step(), {
    message: 'typing step "a step": the text did not arrive in 4 attempts',
  });
  assert.equal(stalling.state.typed, 4);
  assert.equal(stalling.state.notes.length, 4);

  // A field that cannot be read never counts as arrived.
  const unreadable = field([() => typed, () => typed]);
  await assert.rejects(
    unreadable.step({ attempts: 2, read: async () => null }),
    /did not arrive in 2 attempts/,
  );
  assert.match(unreadable.state.notes[0], /The field holds nothing readable of 5$/);
});
