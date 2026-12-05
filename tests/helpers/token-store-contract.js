// The store adapter contract of the token backend seam (server/features/ssh/
// token-backend.js), checked against an adapter whose store holds exactly one token
// `id` as plaintext and no marker.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function checkTokenStoreAdapter(
  adapter,
  { kind, id, origin, placement, secret },
) {
  const ref = randomUUID();
  const otherRef = randomUUID();
  const initial = [{ id, origin, placement, secret }];
  assert.equal(adapter.kind, kind);
  assert.deepEqual(await adapter.plaintext(), initial);
  assert.deepEqual(await adapter.markers(), []);
  assert.equal(await adapter.commit(id, ref, `${secret}x`), false);
  assert.deepEqual(await adapter.plaintext(), initial);
  assert.equal(await adapter.commit(id, ref, secret), true);
  assert.deepEqual(await adapter.plaintext(), []);
  assert.deepEqual(await adapter.markers(), [ref]);
  await adapter.settle();
  assert.equal(await adapter.takeIn(otherRef, secret), false);
  assert.equal(await adapter.takeIn(ref, secret), true);
  assert.deepEqual(await adapter.plaintext(), initial);
  assert.deepEqual(await adapter.markers(), []);
}
