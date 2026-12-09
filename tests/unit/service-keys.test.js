// The service door's lookup (server/features/assistants/service-keys.js): credential
// names to the marker's ref and origin, proved against the record the vault last
// listed. Stub stores and a vault token backend stub over a Map.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ServiceKeys } from "../../server/features/assistants/service-keys.js";

const BOT_ID = "4242";
const bindings = {
  telegram: {
    kind: "agent-telegram",
    origin: "http://127.0.0.1:9101",
    placement: { in: "path", prefix: "bot" },
  },
  deepgram: {
    kind: "deepgram",
    origin: "http://127.0.0.1:9102",
    placement: { in: "header", name: "authorization", prefix: "Token " },
  },
  brave: {
    kind: "brave",
    origin: "http://127.0.0.1:9103",
    placement: { in: "header", name: "x-subscription-token", prefix: "" },
  },
};

/**
 * A vault token backend stub: `records` what it last listed (null: not listed yet),
 * `vault` what a list answers (a list that rejects while `down`).
 */
function stubVault({ mode = "vault" } = {}) {
  const backend = {
    mode,
    down: false,
    listed: new Map(),
    vault: new Map(),
    lists: 0,
    async list() {
      backend.lists += 1;
      await new Promise((resolve) => setImmediate(resolve));
      if (backend.down)
        throw Object.assign(Error("vault unreachable"), {
          code: "SSH_VAULT_UNREACHABLE",
        });
      backend.listed = new Map(backend.vault);
      return [...backend.listed.values()];
    },
    holds: (ref) => (backend.listed === null ? null : backend.listed.has(ref)),
    record: (ref) => backend.listed?.get(ref) ?? null,
  };
  return backend;
}

// A record of `binding` in the vault, listed unless `listed` is false.
function put(tokens, binding, { listed = true } = {}) {
  const ref = randomUUID();
  const record = { ref, ...binding };
  tokens.vault.set(ref, record);
  if (listed && tokens.listed) tokens.listed.set(ref, record);
  return ref;
}

function stores(markers = {}) {
  return {
    bots: {
      // undefined: no bot with this id; null: a bot without a marker.
      botMarker: (botId) => (botId === BOT_ID ? (markers.telegram ?? null) : undefined),
      binding: () => bindings.telegram,
    },
    speech: {
      marker: () => markers.deepgram ?? null,
      deepgramBinding: () => bindings.deepgram,
    },
    webSearch: {
      braveMarker: () => markers.brave ?? null,
      braveBinding: () => bindings.brave,
    },
  };
}

function serviceKeys(tokens, markers, present = {}) {
  const live = stores(markers);
  return new ServiceKeys({
    tokens,
    bots: () => (present.bots === false ? null : live.bots),
    speech: () => (present.speech === false ? null : live.speech),
    webSearch: () => (present.webSearch === false ? null : live.webSearch),
  });
}

test("t-<botId>, deepgram and brave map to their marker's ref and origin", async () => {
  const tokens = stubVault();
  const markers = {
    telegram: put(tokens, bindings.telegram),
    deepgram: put(tokens, bindings.deepgram),
    brave: put(tokens, bindings.brave),
  };
  const keys = serviceKeys(tokens, markers);
  assert.deepEqual(await keys.target(`t-${BOT_ID}`), {
    ref: markers.telegram,
    origin: bindings.telegram.origin,
  });
  assert.deepEqual(await keys.target("deepgram"), {
    ref: markers.deepgram,
    origin: bindings.deepgram.origin,
  });
  assert.deepEqual(await keys.target("brave"), {
    ref: markers.brave,
    origin: bindings.brave.origin,
  });
  assert.equal(tokens.lists, 0);
});

test("file mode, an unknown name and a bot id no bot has answer null", async () => {
  const file = stubVault({ mode: "file" });
  const fileMarkers = { deepgram: put(file, bindings.deepgram) };
  assert.equal(await serviceKeys(file, fileMarkers).target("deepgram"), null);

  const tokens = stubVault();
  const markers = {
    telegram: put(tokens, bindings.telegram),
    deepgram: put(tokens, bindings.deepgram),
    brave: put(tokens, bindings.brave),
  };
  const keys = serviceKeys(tokens, markers);
  for (const name of ["t-1", "t-", "t-abc", "telegram", "openai", "", "Brave"])
    assert.equal(await keys.target(name), null, name);
  // A store that is not there (the agent feature switched off).
  const off = serviceKeys(tokens, markers, {
    bots: false,
    speech: false,
    webSearch: false,
  });
  for (const name of [`t-${BOT_ID}`, "deepgram", "brave"])
    assert.equal(await off.target(name), null, name);
});

test("no marker is missing; a ref the vault lacks is missing", async () => {
  const tokens = stubVault();
  const none = serviceKeys(tokens, {});
  for (const name of [`t-${BOT_ID}`, "deepgram", "brave"])
    assert.equal(await none.target(name), "missing", name);
  const gone = serviceKeys(tokens, {
    telegram: randomUUID(),
    deepgram: randomUUID(),
    brave: randomUUID(),
  });
  for (const name of [`t-${BOT_ID}`, "deepgram", "brave"])
    assert.equal(await gone.target(name), "missing", name);
});

test("a record of another kind or binding is missing", async () => {
  const tokens = stubVault();
  const markers = {
    // The kind of the voice's keys, with the Deepgram binding.
    deepgram: put(tokens, { ...bindings.deepgram, kind: "speech" }),
    // The right kind, bound to another origin.
    brave: put(tokens, { ...bindings.brave, origin: "http://127.0.0.1:9199" }),
    // The right kind and origin, another placement.
    telegram: put(tokens, {
      ...bindings.telegram,
      placement: { in: "header", name: "authorization", prefix: "Bearer " },
    }),
  };
  const keys = serviceKeys(tokens, markers);
  for (const name of [`t-${BOT_ID}`, "deepgram", "brave"])
    assert.equal(await keys.target(name), "missing", name);
});

test("a vault that has not listed is asked once for all lookups; no answer is no-vault", async () => {
  const tokens = stubVault();
  tokens.listed = null;
  const markers = {
    telegram: put(tokens, bindings.telegram),
    deepgram: put(tokens, bindings.deepgram),
    brave: put(tokens, bindings.brave),
  };
  const keys = serviceKeys(tokens, markers);
  const found = await Promise.all(
    [`t-${BOT_ID}`, "deepgram", "brave"].map((name) => keys.target(name)),
  );
  assert.equal(tokens.lists, 1);
  assert.deepEqual(
    found.map((entry) => entry.ref),
    [markers.telegram, markers.deepgram, markers.brave],
  );

  const down = stubVault();
  down.listed = null;
  down.down = true;
  const unanswered = serviceKeys(down, {
    telegram: put(down, bindings.telegram),
    deepgram: put(down, bindings.deepgram),
    brave: put(down, bindings.brave),
  });
  const answers = await Promise.all(
    [`t-${BOT_ID}`, "deepgram", "brave"].map((name) => unanswered.target(name)),
  );
  assert.deepEqual(answers, ["no-vault", "no-vault", "no-vault"]);
  assert.equal(down.lists, 1);
  // A later lookup asks again.
  assert.equal(await unanswered.target("brave"), "no-vault");
  assert.equal(down.lists, 2);
});
