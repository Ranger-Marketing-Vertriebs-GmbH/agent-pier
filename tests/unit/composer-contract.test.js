import assert from "node:assert/strict";
import test from "node:test";
import {
  composerCanSend,
  composerContract,
} from "../../web/features/chat/composer-contract.js";

function make(overrides = {}) {
  const calls = { submit: [], setText: [], setSent: [], add: [], remove: [] };
  const state = {
    session: { id: "s1", tool: "claude", status: "running", pipeline: null },
    text: "hello",
    setText: (v) => calls.setText.push(v),
    setSent: (v) => calls.setSent.push(v),
    sent: false,
    busy: false,
    deliveryLocked: false,
    sendHeld: false,
    modelPending: false,
    requestPending: false,
    submit: (event) => calls.submit.push(event),
    attachments: {
      attachments: [],
      pending: [],
      uploading: false,
      blocked: false,
      add: (f) => calls.add.push(f),
      remove: (id) => calls.remove.push(id),
    },
    ...overrides,
  };
  return { state, calls };
}

test("the contract has exactly the version 1 keys", () => {
  const { state } = make();
  assert.deepEqual(Object.keys(composerContract(state)).sort(), [
    "attachments",
    "busy",
    "canSend",
    "canType",
    "send",
    "session",
    "setText",
    "status",
    "text",
  ]);
  assert.deepEqual(Object.keys(composerContract(state).attachments).sort(), [
    "add",
    "items",
    "remove",
    "uploading",
  ]);
  assert.deepEqual(composerContract(state).session, {
    id: "s1",
    cli: "claude",
    status: "running",
  });
});

test("canSend is false for each reason of the Send button and true otherwise", () => {
  assert.equal(composerContract(make().state).canSend, true);
  const att = (patch) => ({ ...make().state.attachments, ...patch });
  const reasons = {
    empty: { text: "  " },
    busy: { busy: true },
    deliveryLocked: { deliveryLocked: true },
    sendHeld: { sendHeld: true },
    modelPending: { modelPending: true },
    uploading: { attachments: att({ uploading: true }) },
    blocked: { attachments: att({ blocked: true }) },
    headless: {
      session: {
        id: "s",
        tool: "claude",
        status: "running",
        pipeline: { headless: true },
      },
    },
    stopped: { session: { id: "s", tool: "claude", status: "exited" } },
  };
  for (const [name, patch] of Object.entries(reasons)) {
    const { state } = make(patch);
    assert.equal(composerCanSend(state), false, name);
    assert.equal(composerContract(state).canSend, false, name);
  }
  const withFile = make({
    text: "",
    attachments: att({ attachments: [{ key: "k", name: "a.txt" }] }),
  }).state;
  assert.equal(composerContract(withFile).canSend, true);
});

test("send submits once when allowed and never otherwise", () => {
  const ok = make();
  composerContract(ok.state).send();
  assert.equal(ok.calls.submit.length, 1);
  assert.equal(typeof ok.calls.submit[0].preventDefault, "function");
  ok.calls.submit[0].preventDefault();
  const no = make({ busy: true });
  composerContract(no.state).send();
  assert.equal(no.calls.submit.length, 0);
});

test("setText sets the draft and clears the sent hint", () => {
  const { state, calls } = make();
  composerContract(state).setText("x");
  assert.deepEqual(calls.setText, ["x"]);
  assert.deepEqual(calls.setSent, [false]);
});

test("status follows request, then sent, else idle", () => {
  assert.equal(composerContract(make().state).status, "idle");
  assert.equal(composerContract(make({ sent: true }).state).status, "sent");
  assert.equal(
    composerContract(make({ sent: true, requestPending: true }).state).status,
    "pending",
  );
});

test("attachment items carry only id and name; actions reach the hook", () => {
  const { state, calls } = make();
  state.attachments.attachments = [
    { key: "a", name: "a.png", path: "/p/a", previewUrl: "blob:x" },
  ];
  state.attachments.pending = [
    { key: "b", name: "b.txt", status: "uploading", file: {} },
    { key: "c", name: "a.png", status: "waiting", receipt: { path: "/p/a" } },
  ];
  state.attachments.uploading = true;
  const contract = composerContract(state);
  assert.deepEqual(contract.attachments.items, [
    { id: "a", name: "a.png" },
    { id: "b", name: "b.txt" },
  ]);
  assert.equal(contract.attachments.uploading, true);
  contract.attachments.add(["f"]);
  contract.attachments.remove("a");
  assert.deepEqual(calls.add, [["f"]]);
  assert.deepEqual(calls.remove, ["a"]);
});

test("canType is false for headless or stopped sessions", () => {
  assert.equal(composerContract(make().state).canType, true);
  assert.equal(
    composerContract(make({ session: { id: "s", tool: "c", status: "exited" } }).state)
      .canType,
    false,
  );
});
