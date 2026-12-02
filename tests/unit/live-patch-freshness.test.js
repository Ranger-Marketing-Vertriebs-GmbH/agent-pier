import test from "node:test";
import assert from "node:assert/strict";
import { LiveInstance } from "../../server/features/live/live-instance.js";
import { ChatSync } from "../../server/features/chat/chat-sync.js";
import { readStamp } from "../../server/lib/read-stamp.js";
import { applyListSync } from "../../web/lib/live/list-sync.js";
import { workspaceStateView } from "../../web/app/workspace-state-view.js";
import { noteReadStamp } from "../../web/lib/read-stamps.js";
import { fakeClient, ok, setup } from "../helpers/live-topic-reader-fixture.js";
import { manualTimers } from "../helpers/manual-timers.js";

// A tab that read the state over REST after the last push, then gets a patch: the
// patch keeps the older read's stamp, so the tab keeps its REST answer. The next full
// read must be sent even though its value equals the patched one, with a later stamp.
function stateTopic(t) {
  const clock = manualTimers();
  const source = { sessions: [{ id: "a", activity: { state: "working" } }] };
  const hooks = {};
  let reads = 0;
  const instance = new LiveInstance({
    definition: {
      name: "state",
      mode: "rows",
      authorize: () => true,
      scopeKey: () => "owner",
      read: async () => {
        reads += 1;
        return { ...structuredClone(source), readStartedAt: readStamp() };
      },
      digest: ({ readStartedAt: _stamp, ...rest }) => rest,
      patch: async (value) => ({ ...value, sessions: structuredClone(source.sessions) }),
      watch: (h) => {
        Object.assign(hooks, h);
        return () => {};
      },
    },
    topicId: "state",
    scopeKey: "owner",
    instance: "hub",
    sync: new ChatSync({}),
    timers: clock.timers,
  });
  t.after(() => instance.stop());
  const frames = [];
  let held = null;
  const values = [];
  instance.add({
    principal: { role: "owner" },
    send: (frame) => {
      frames.push(frame);
      if (frame.data) {
        held = applyListSync(frame.type === "delta" ? held : null, frame.data);
        values.push({ data: held.list, readAt: frame.readAt });
      }
    },
  });
  return { clock, source, hooks, frames, values, reads: () => reads };
}

test("after a patch, an unchanged full read is still sent, read later than the patch", async (t) => {
  const s = stateTopic(t);
  await s.clock.advance(0);
  // The tab's refresh() reads the state now, later than the push it holds.
  const refresh = {
    ...structuredClone(s.source),
    readStartedAt: readStamp(),
  };
  s.source.sessions[0].activity.state = "idle";
  s.hooks.patch("session:a");
  await s.clock.advance(200);
  const patched = s.values.at(-1);
  assert.equal(patched.data.sessions[0].activity.state, "idle");
  // The tab keeps its refresh answer over the patch: it was read later.
  const hidden = workspaceStateView({ data: patched.data }, { basis: {}, data: refresh });
  assert.equal(hidden.data.sessions[0].activity.state, "working");
  // The next collect reads the same state: it is sent anyway, and now shows.
  s.hooks.invalidate();
  await s.clock.advance(200);
  const full = s.values.at(-1);
  assert.notEqual(full, patched);
  assert.ok(full.readAt > refresh.readStartedAt);
  const shown = workspaceStateView({ data: full.data }, { basis: {}, data: refresh });
  assert.equal(shown.data.sessions[0].activity.state, "idle");
  // Once a full read after the patch went out, unchanged reads send nothing again.
  const sent = s.frames.length;
  s.hooks.invalidate();
  await s.clock.advance(200);
  assert.equal(s.frames.length, sent);
});

test("a reader whose own REST read is newer than a patch shows the next full read", async (t) => {
  const s = stateTopic(t);
  await s.clock.advance(0);
  const responses = [];
  const r = setup("state", { client: fakeClient({ connected: true }), responses });
  t.after(r.reader.stop);
  r.client.emit({ type: "data", ...s.values.at(-1), revision: 1 });
  // After a gap the reader reads the route itself.
  responses.push(
    ok(noteReadStamp(structuredClone({ ...s.source, readStartedAt: 0 }), readStamp())),
  );
  await r.reader.refresh();
  s.source.sessions[0].activity.state = "idle";
  s.hooks.patch("session:a");
  await s.clock.advance(200);
  r.client.emit({ type: "data", ...s.values.at(-1), revision: 2 });
  assert.equal(r.last().data.sessions[0].activity.state, "working");
  s.hooks.invalidate();
  await s.clock.advance(200);
  r.client.emit({ type: "data", ...s.values.at(-1), revision: 3 });
  assert.equal(r.last().data.sessions[0].activity.state, "idle");
});
