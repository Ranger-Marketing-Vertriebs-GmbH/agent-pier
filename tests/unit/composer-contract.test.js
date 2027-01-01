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
      loading: false,
      supported: true,
      blocked: false,
      add: (f) => calls.add.push(f),
      remove: (id) => calls.remove.push(id),
    },
    ...overrides,
  };
  return { state, calls };
}

test("the contract has these version 1 keys and no host internals", () => {
  const { state } = make();
  assert.deepEqual(Object.keys(composerContract(state)).sort(), [
    "attachments",
    "busy",
    "canSend",
    "canStop",
    "canType",
    "maxLength",
    "send",
    "session",
    "setText",
    "status",
    "stop",
    "stopping",
    "text",
  ]);
  assert.deepEqual(Object.keys(composerContract(state).attachments).sort(), [
    "add",
    "canAdd",
    "canRemove",
    "error",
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

test("attachment items carry only id, name, status and error; actions reach the hook", () => {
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
    { id: "a", name: "a.png", status: "ready", error: null },
    { id: "b", name: "b.txt", status: "uploading", error: null },
  ]);
  assert.equal(contract.attachments.uploading, true);
  state.attachments.uploading = false;
  state.attachments.pending = [];
  composerContract(state).attachments.add(["f"]);
  composerContract(state).attachments.remove("a");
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

test("item statuses: ready, uploading, failed; item keys error, id, name, status", () => {
  const { state } = make();
  state.attachments.attachments = [{ key: "a", name: "a", path: "/a" }];
  state.attachments.pending = [
    { key: "w", name: "w", status: "waiting" },
    { key: "f", name: "f", status: "failed", receipt: { path: "/a" } },
  ];
  const items = composerContract(state).attachments.items;
  assert.deepEqual(
    items.map((item) => item.status),
    ["ready", "uploading", "failed"],
  );
  for (const item of items)
    assert.deepEqual(Object.keys(item).sort(), ["error", "id", "name", "status"]);
});

test("attachments.error is the shown text or null", () => {
  const { state } = make();
  assert.equal(composerContract(state).attachments.error, null);
  state.attachments.error = "Too many files";
  assert.equal(composerContract(state).attachments.error, "Too many files");
});

test("busy includes the delivery lock", () => {
  assert.equal(composerContract(make({ deliveryLocked: true }).state).busy, true);
  assert.equal(composerContract(make().state).busy, false);
});

test("add and canAdd follow the default attachments control", () => {
  const headless = {
    id: "s",
    tool: "c",
    status: "running",
    pipeline: { headless: true },
  };
  const reasons = {
    deliveryLocked: { deliveryLocked: true },
    busy: { busy: true },
    modelPending: { modelPending: true },
    headless: { session: headless },
    stopped: { session: { id: "s", tool: "c", status: "exited" } },
    login: { session: { id: "s", tool: "c", status: "running", purpose: "login" } },
  };
  for (const [name, patch] of Object.entries(reasons)) {
    const { state, calls } = make(patch);
    const contract = composerContract(state);
    contract.attachments.add(["f"]);
    assert.equal(calls.add.length, 0, name);
    assert.equal(contract.attachments.canAdd, false, name);
  }
  const { state, calls } = make();
  const contract = composerContract(state);
  contract.attachments.add(["f"]);
  assert.equal(calls.add.length, 1);
  assert.equal(contract.attachments.canAdd, true);
});

test("send returns nothing", () => {
  assert.equal(composerContract(make().state).send(), undefined);
  assert.equal(composerContract(make({ busy: true }).state).send(), undefined);
});

test("canType is false when headless", () => {
  const session = { id: "s", tool: "c", status: "running", pipeline: { headless: true } };
  assert.equal(composerContract(make({ session }).state).canType, false);
});

test("canAdd and add follow the hook's own gates", () => {
  for (const patch of [{ supported: false }, { loading: true }, { uploading: true }]) {
    const { state, calls } = make();
    Object.assign(state.attachments, patch);
    const contract = composerContract(state);
    contract.attachments.add(["f"]);
    assert.equal(calls.add.length, 0, JSON.stringify(patch));
    assert.equal(contract.attachments.canAdd, false, JSON.stringify(patch));
  }
});

test("setText ignores a value that is not a string", () => {
  for (const value of [5, null, undefined, { a: 1 }, ["x"], true]) {
    const { state, calls } = make();
    composerContract(state).setText(value);
    assert.deepEqual(calls.setText, [], String(value));
    assert.deepEqual(calls.setSent, [], String(value));
  }
});

test("maxLength is 32000 and setText cuts a longer string to it", () => {
  const { state, calls } = make();
  const contract = composerContract(state);
  assert.equal(contract.maxLength, 32000);
  contract.setText("x".repeat(32001));
  contract.setText("y".repeat(32000));
  contract.setText("short");
  assert.equal(calls.setText[0].length, 32000);
  assert.equal(calls.setText[0], "x".repeat(32000));
  assert.equal(calls.setText[1].length, 32000);
  assert.equal(calls.setText[2], "short");
  assert.deepEqual(calls.setSent, [false, false, false]);
});

test("remove and canRemove follow the default remove control", () => {
  const headless = {
    id: "s",
    tool: "c",
    status: "running",
    pipeline: { headless: true },
  };
  const reasons = {
    deliveryLocked: { deliveryLocked: true },
    busy: { busy: true },
    modelPending: { modelPending: true },
    headless: { session: headless },
    stopped: { session: { id: "s", tool: "c", status: "exited" } },
    login: { session: { id: "s", tool: "c", status: "running", purpose: "login" } },
    uploading: { attachments: { ...make().state.attachments, uploading: true } },
    loading: { attachments: { ...make().state.attachments, loading: true } },
  };
  for (const [name, patch] of Object.entries(reasons)) {
    const { state, calls } = make(patch);
    const contract = composerContract(state);
    contract.attachments.remove("a");
    assert.equal(calls.remove.length, 0, name);
    assert.equal(contract.attachments.canRemove, false, name);
  }
  const { state, calls } = make();
  const contract = composerContract(state);
  contract.attachments.remove("a");
  assert.deepEqual(calls.remove, ["a"]);
  assert.equal(contract.attachments.canRemove, true);
});

test("a failed item carries the reason the built-in list shows, others null", () => {
  const { state } = make();
  state.attachments.attachments = [{ key: "a", name: "a", path: "/a" }];
  state.attachments.pending = [
    { key: "f", name: "f", status: "failed", error: "Too large", file: {} },
    { key: "g", name: "g", status: "failed" },
    { key: "u", name: "u", status: "uploading", error: "stale" },
  ];
  const items = composerContract(state).attachments.items;
  assert.deepEqual(
    items.map((item) => item.error),
    [null, "Too large", null, null],
  );
});

test("stop ends the running answer once, and never without one", () => {
  const contractOf = (answer) => {
    let stops = 0;
    const answerStop = { available: false, stopping: false, ...answer };
    const { state } = make({ answerStop: { ...answerStop, stop: () => stops++ } });
    const contract = composerContract(state);
    assert.equal(contract.stop(), undefined);
    return [contract.canStop, contract.stopping, stops];
  };
  assert.deepEqual(contractOf({}), [false, false, 0]);
  assert.deepEqual(contractOf({ available: true }), [true, false, 1]);
  assert.deepEqual(contractOf({ available: true, stopping: true }), [false, true, 0]);
  assert.equal(composerContract(make().state).canStop, false);
});
