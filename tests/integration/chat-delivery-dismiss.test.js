import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { applicationFixture } from "../helpers/application.js";

// An uncertain receipt as a lost Enter leaves it; every terminal access is recorded.
async function fixture(t, { status = "uncertain", phase = "submit-intent" } = {}) {
  const f = await applicationFixture(t);
  const delivery = f.application.chatDelivery;
  const session = {
    id: "dismiss",
    tool: "codex",
    accountId: "fixture",
    status: "running",
  };
  const text = "Old message";
  const deliveryId = randomUUID();
  const scope = JSON.stringify([session.id, session.accountId, session.tool, null]);
  const file = delivery.file(session.id, deliveryId);
  delivery.write(file, {
    version: 1,
    deliveryId,
    scope,
    hash: createHash("sha256")
      .update(JSON.stringify([text, true]))
      .digest("hex"),
    status,
    attemptId: deliveryId,
    reason: "CHAT_SUBMIT_UNCONFIRMED",
    journal: { phase, generation: "runtime-a" },
  });
  const terminal = [];
  const changes = [];
  const onChange = delivery.onChange;
  delivery.onChange = (id) => {
    changes.push(id);
    onChange?.(id);
  };
  f.application.requests.list = async () => ({ requests: [] });
  f.application.requests.hasPending = () => false;
  f.application.models.guardInput = async () => {};
  f.application.sessions.get = async (id) => {
    if (id !== session.id) throw Object.assign(Error("Unknown session"), { status: 404 });
    return session;
  };
  f.application.sessions.withChatInput = (id, operation) =>
    f.application.sessions.serial(() => {
      terminal.push("lock");
      return operation({
        session,
        raw: "",
        generation: "runtime-a",
        recoveryGeneration: "runtime-a",
        composer: { state: "text", text },
        write: async (value, { onPhase }) => {
          terminal.push(["write", value]);
          await onPhase("submit-intent");
          await onPhase("submitted");
        },
      });
    }, id);
  const post = (
    id = deliveryId,
    body = { deliveryScope: scope },
    sessionId = session.id,
  ) =>
    f.request(`/api/sessions/${sessionId}/input/${id}/dismiss`, { method: "POST", body });
  const read = async () =>
    (
      await f.request(
        `/api/sessions/${session.id}/input/${deliveryId}?scope=${encodeURIComponent(scope)}`,
      )
    ).json();
  return {
    f,
    delivery,
    session,
    scope,
    deliveryId,
    file,
    text,
    terminal,
    changes,
    post,
    status: read,
  };
}

test("dismissing an uncertain delivery ends it for good and writes nothing to the terminal", async (t) => {
  const x = await fixture(t);
  assert.equal((await x.status()).status, "uncertain");
  x.changes.length = 0;
  const response = await x.post();
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.deliveryId, x.deliveryId);
  assert.equal(result.dismissed, true);
  // Durable: a reload or another tab reads the same answer.
  assert.equal((await x.status()).dismissed, true);
  assert.equal(typeof x.delivery.read(x.file).dismissedAt, "number");
  // Pushed over the live channel like every receipt write.
  assert.deepEqual(x.changes, [x.session.id]);
  assert.deepEqual(x.terminal, []);
});

test("dismissing twice answers the same without another write", async (t) => {
  const x = await fixture(t);
  const first = await (await x.post()).json();
  const at = x.delivery.read(x.file).dismissedAt;
  x.changes.length = 0;
  const again = await x.post();
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), first);
  assert.equal(x.delivery.read(x.file).dismissedAt, at);
  assert.deepEqual(x.changes, []);
  assert.deepEqual(x.terminal, []);
});

test("a dismissed delivery is never delivered again or confirmed later", async (t) => {
  const x = await fixture(t, { phase: "pasted" });
  await x.post();
  const recovery = await x.f.request(
    `/api/sessions/${x.session.id}/input/${x.deliveryId}/recovery`,
    {
      method: "POST",
      body: {
        attemptId: randomUUID(),
        expectedAttemptId: x.deliveryId,
        deliveryScope: x.scope,
        text: x.text,
        mode: "retry",
      },
    },
  );
  assert.equal(recovery.status, 409);
  // A late native event neither accepts it nor clears the prompt after a hook block.
  x.delivery.accept(x.session.id, x.deliveryId, { kind: "accepted" });
  await x.delivery.block(x.session.id, x.file, { kind: "dropped" });
  const result = await x.status();
  assert.equal(result.status, "uncertain");
  assert.equal(result.dismissed, true);
  assert.deepEqual(x.terminal, []);
});

test("a rejected delivery can be dismissed as well", async (t) => {
  const x = await fixture(t, { status: "rejected", phase: "reserved" });
  const result = await (await x.post()).json();
  assert.equal(result.status, "rejected");
  assert.equal(result.dismissed, true);
  assert.deepEqual(x.terminal, []);
});

test("a delivered message has no state to dismiss and stays as it is", async (t) => {
  const x = await fixture(t, { status: "handed-off", phase: "submitted" });
  const response = await x.post();
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.status, "handed-off");
  assert.equal(result.dismissed, undefined);
  assert.equal(x.delivery.read(x.file).dismissedAt, undefined);
});

test("dismissal refuses unknown and foreign deliveries and changes nothing", async (t) => {
  const x = await fixture(t);
  x.changes.length = 0;
  assert.equal((await x.post(randomUUID())).status, 404);
  assert.equal((await x.post("not-a-delivery")).status, 400);
  const foreign = JSON.stringify([x.session.id, "another-account", "codex", null]);
  assert.equal((await x.post(x.deliveryId, { deliveryScope: foreign })).status, 409);
  assert.equal((await x.post(x.deliveryId, {})).status, 409);
  assert.equal((await x.post(x.deliveryId, undefined, "other-session")).status, 404);
  assert.equal((await x.status()).dismissed, undefined);
  assert.deepEqual(x.changes, []);
  assert.deepEqual(x.terminal, []);
});

test("a delivery that is still being handed over cannot be dismissed", async (t) => {
  const x = await fixture(t);
  x.delivery.active.add(x.file);
  assert.equal((await x.post()).status, 409);
  x.delivery.active.delete(x.file);
  assert.equal((await x.status()).dismissed, undefined);
});

test("a dismissal during a running redelivery is refused, so the retry stands", async (t) => {
  const x = await fixture(t, { phase: "pasted" });
  // The redelivery pauses after its checks, before it owns the receipt as active.
  let release;
  let entered;
  const gate = new Promise((resolve) => (release = resolve));
  const checking = new Promise((resolve) => (entered = resolve));
  x.f.application.models.guardInput = async () => {
    entered();
    await gate;
  };
  const recovery = x.f.request(
    `/api/sessions/${x.session.id}/input/${x.deliveryId}/recovery`,
    {
      method: "POST",
      body: {
        attemptId: randomUUID(),
        expectedAttemptId: x.deliveryId,
        deliveryScope: x.scope,
        text: x.text,
        mode: "retry",
      },
    },
  );
  let refused;
  try {
    await checking;
    refused = await x.post();
  } finally {
    release();
  }
  assert.equal((await (await recovery).json()).status, "handed-off");
  assert.equal(refused.status, 409);
  assert.equal((await x.status()).dismissed, undefined);
});
