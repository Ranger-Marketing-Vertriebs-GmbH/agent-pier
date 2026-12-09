// keyStorageOf: where a service key lives, as a bot record or a settings view shows it.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { keyStorageOf } from "../../server/features/ssh/key-storage-view.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { AGENT_TELEGRAM_KIND } from "../../server/features/ssh/vault-token-wire.js";

const placement = { in: "path", prefix: "bot" };
const kind = AGENT_TELEGRAM_KIND;
const SECRET = [4242, "word".repeat(8) + "abc"].join(":");

// A vault backend stub: `held` the refs it lists (null: not answered yet).
function vault({ held = new Set(), fileReason = null } = {}) {
  return {
    mode: "vault",
    holds: (ref) => (held === null ? null : held.has(ref)),
    fileReasonFor: () => fileReason,
  };
}
const none = { keyStorage: null, keyFileReason: null };

test("file mode and no key have no storage", () => {
  const files = createFileTokenBackend();
  assert.deepEqual(keyStorageOf(files, { kind, placement, secret: SECRET }), none);
  assert.deepEqual(keyStorageOf(files, { kind, placement, ref: randomUUID() }), none);
  assert.deepEqual(keyStorageOf(vault(), { kind, placement }), none);
  assert.deepEqual(
    keyStorageOf(vault(), { kind, placement, ref: null, secret: null }),
    none,
  );
});

test("a marker is vault, or missing once the vault lists no such ref", () => {
  const ref = randomUUID();
  assert.deepEqual(
    keyStorageOf(vault({ held: new Set([ref]) }), { kind, placement, ref }),
    {
      keyStorage: "vault",
      keyFileReason: null,
    },
  );
  // Not answered yet: the marker still counts.
  assert.deepEqual(keyStorageOf(vault({ held: null }), { kind, placement, ref }), {
    keyStorage: "vault",
    keyFileReason: null,
  });
  assert.deepEqual(keyStorageOf(vault(), { kind, placement, ref }), {
    keyStorage: "missing",
    keyFileReason: null,
  });
});

test("a plaintext key is file with the backend's reason, else outside-limits for a short one", () => {
  assert.deepEqual(keyStorageOf(vault(), { kind, placement, secret: SECRET }), {
    keyStorage: "file",
    keyFileReason: null,
  });
  assert.deepEqual(
    keyStorageOf(vault({ fileReason: "update-needed" }), {
      kind,
      placement,
      secret: "1:short",
    }),
    { keyStorage: "file", keyFileReason: "update-needed" },
  );
  assert.deepEqual(keyStorageOf(vault(), { kind, placement, secret: "1:short" }), {
    keyStorage: "file",
    keyFileReason: "outside-limits",
  });
});
