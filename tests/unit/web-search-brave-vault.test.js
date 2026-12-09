// The Brave key in vault mode: WebSearchSettings keeps a marker row (brave_vault_ref)
// instead of the key, and resolve() answers a holder's door values for it. The vault is
// a stub over a Map, the door a stub of ServiceAccess.door.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { WebSearchSettings } from "../../server/features/assistants/web-search-settings.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { GATEWAY_HOLDER } from "../../server/features/providers/model-access.js";
import { validSecret } from "../../server/features/ssh/vault-token-wire.js";
import { writePrivate } from "../../server/lib/storage.js";
import { checkTokenStoreAdapter } from "../helpers/token-store-contract.js";

const KEY = "search-words-for-a-test";
const NEXT = "search-words-for-a-second-test";
const PLACEMENT = { in: "header", name: "x-subscription-token", prefix: "" };
const DOOR_TOKEN = "T".repeat(43);
const COPY = "copied-words-for-a-test";

/** A vault token backend over a Map, as in native-telegram-vault.test.js. */
function stubVault({ mode = "vault" } = {}) {
  const records = new Map();
  const log = [];
  const backend = {
    mode,
    down: false,
    listed: true,
    reason: null,
    records,
    log,
    fileReasonFor: () => (mode === "vault" ? backend.reason : null),
    async put(binding, secret) {
      log.push("put");
      if (backend.down)
        throw Object.assign(Error("vault unreachable"), {
          code: "SSH_VAULT_UNREACHABLE",
          status: 503,
        });
      if (mode !== "vault" || backend.fileReasonFor(binding.kind)) return null;
      if (!validSecret(binding.placement, secret, binding.kind)) return null;
      const ref = randomUUID();
      records.set(ref, { ref, ...binding, secret });
      return ref;
    },
    async remove(ref) {
      log.push(`remove ${ref}`);
      records.delete(ref);
    },
    holds: (ref) => (mode !== "vault" ? false : backend.listed ? records.has(ref) : null),
    record: (ref) => {
      const entry = records.get(ref);
      return entry ? { ...entry, secret: undefined } : null;
    },
  };
  return backend;
}

function setup(t, { tokens = stubVault(), file = false, door = true } = {}) {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "brave-vault-")));
  const connections = new ProviderConnections({
    dataDir: path.join(dataDir, "providers"),
  });
  const holders = [];
  if (door)
    connections.serviceAccess = {
      door: (holder) => {
        holders.push(holder);
        return { token: DOOR_TOKEN, url: (s) => "http://127.0.0.1:9/svc/" + s };
      },
    };
  const settings = new WebSearchSettings({
    dataDir,
    connections,
    ...(!file && { tokens }),
  });
  t.after(() => {
    settings.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const count = (table) =>
    settings.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  const dbFile = path.join(dataDir, "assistants", "web-search.sqlite");
  const bytes = () =>
    ["", "-wal"]
      .map((suffix) => dbFile + suffix)
      .filter((name) => fs.existsSync(name))
      .map((name) => fs.readFileSync(name));
  const save = (input) =>
    settings.withBraveKey(input, (vaultRef) => settings.save(input, { vaultRef }));
  return { settings, connections, tokens, holders, count, bytes, save };
}
const revision = (s) => s.settings.get().revision;

test("resolve answers the four shapes", async (t) => {
  const agent = "model:agent:a1";
  // No key.
  const s = setup(t);
  await s.save({ revision: 0, provider: "brave" });
  const none = { provider: "brave", requiresPlugin: true, unavailable: true };
  assert.deepEqual(s.settings.resolve(), none);
  // A marker and a door, per holder.
  await s.save({ revision: 1, provider: "brave", braveKey: KEY });
  const doorShape = {
    provider: "brave",
    key: DOOR_TOKEN,
    baseUrl: "http://127.0.0.1:9/svc/brave",
    vault: true,
    requiresPlugin: true,
  };
  s.holders.length = 0;
  assert.deepEqual(s.settings.resolve(), doorShape);
  assert.deepEqual(s.settings.resolve(agent), doorShape);
  assert.deepEqual(s.holders, [GATEWAY_HOLDER, agent]);
  const sameKey = { revision: 2, provider: "brave" };
  assert.deepEqual(s.settings.preview(sameKey), doorShape);
  assert.deepEqual(s.settings.preview(sameKey, agent), doorShape);
  // A typed key previews as a file key; a removal as no key.
  assert.deepEqual(s.settings.preview({ ...sameKey, braveKey: NEXT }), {
    provider: "brave",
    key: NEXT,
    requiresPlugin: true,
  });
  assert.deepEqual(s.settings.preview({ ...sameKey, braveKey: null }), none);
  // A marker the vault lacks.
  s.tokens.records.clear();
  assert.deepEqual(s.settings.resolve(), none);
  assert.deepEqual(s.settings.resolve(agent), none);

  // A marker and no door (the broker does not listen).
  const n = setup(t, { door: false });
  await n.save({ revision: 0, provider: "brave", braveKey: KEY });
  const noDoor = {
    provider: "brave",
    vault: true,
    requiresPlugin: true,
    unavailable: true,
  };
  assert.deepEqual(n.settings.resolve(), noDoor);
  assert.deepEqual(n.settings.resolve(agent), noDoor);
  n.connections.serviceAccess = { door: () => null };
  assert.deepEqual(n.settings.resolve(), noDoor);
  // A door that cannot be issued (its token not written) is an absent door.
  n.connections.serviceAccess = {
    door: () => {
      throw Object.assign(new Error("not written"), { code: "EACCES" });
    },
  };
  assert.deepEqual(n.settings.resolve(), noDoor);
  assert.deepEqual(n.settings.resolve(agent), noDoor);
  assert.deepEqual(n.settings.preview({ revision: 1, provider: "brave" }), noDoor);
});

test("a file key resolves exactly as before", async (t) => {
  for (const options of [{ file: true }, { tokens: stubVault({ mode: "file" }) }]) {
    const s = setup(t, options);
    await s.save({ revision: 0, provider: "brave", braveKey: KEY });
    assert.equal(s.count("credentials"), 1);
    assert.equal(s.count("brave_vault_ref"), 0);
    assert.deepEqual(s.settings.resolve(), {
      provider: "brave",
      key: KEY,
      requiresPlugin: true,
    });
    assert.deepEqual(s.settings.preview({ revision: 1, provider: "brave" }), {
      provider: "brave",
      key: KEY,
      requiresPlugin: true,
    });
    assert.deepEqual(s.settings.get(), {
      revision: 1,
      provider: "brave",
      hasBraveKey: true,
      ready: true,
      braveKeyStorage: null,
      braveKeyFileReason: null,
    });
  }
  // A vault that keeps it a file (a key below 8 characters): still the file shape.
  const s = setup(t);
  await s.save({ revision: 0, provider: "brave", braveKey: "short" });
  assert.deepEqual(s.settings.resolve(), {
    provider: "brave",
    key: "short",
    requiresPlugin: true,
  });
});

test("get() counts a marker as a key and names braveKeyStorage", async (t) => {
  const s = setup(t);
  await s.save({ revision: 0, provider: "brave", braveKey: KEY });
  const ref = s.settings.braveMarker();
  assert.deepEqual(s.settings.get(), {
    revision: 1,
    provider: "brave",
    hasBraveKey: true,
    ready: true,
    braveKeyStorage: "vault",
    braveKeyFileReason: null,
  });
  // Not answered yet: still a key.
  s.tokens.listed = false;
  assert.equal(s.settings.get().hasBraveKey, true);
  s.tokens.listed = true;
  s.tokens.records.delete(ref);
  const missing = s.settings.get();
  assert.equal(missing.hasBraveKey, false);
  assert.equal(missing.ready, false);
  assert.equal(missing.braveKeyStorage, "missing");
  // A key the vault would refuse stays a file with its reason.
  await s.save({ revision: 1, provider: "brave", braveKey: "short" });
  assert.equal(s.settings.get().braveKeyStorage, "file");
  assert.equal(s.settings.get().braveKeyFileReason, "outside-limits");
});

test("save, rotation, removal (braveKey: null), failed write, unreachable vault", async (t) => {
  const s = setup(t);
  await s.save({ revision: 0, provider: "brave", braveKey: KEY });
  assert.equal(s.count("credentials"), 0);
  const old = s.settings.braveMarker();
  const record = s.tokens.records.get(old);
  assert.equal(record.secret, KEY);
  assert.equal(record.kind, "brave");
  assert.equal(new URL(record.origin).hostname, "api.search.brave.com");
  assert.deepEqual(record.placement, PLACEMENT);
  assert.deepEqual(s.settings.braveBinding(), {
    kind: "brave",
    origin: "https://api.search.brave.com",
    placement: PLACEMENT,
  });

  // Rotation: put, write, then the old ref goes.
  s.tokens.log.length = 0;
  const rotate = { revision: 1, provider: "brave", braveKey: NEXT };
  await s.settings.withBraveKey(rotate, (vaultRef) => {
    s.tokens.log.push("write");
    assert.equal(s.tokens.records.get(old).secret, KEY);
    return s.settings.save(rotate, { vaultRef });
  });
  const current = s.settings.braveMarker();
  assert.deepEqual(s.tokens.log, ["put", "write", `remove ${old}`]);
  assert.deepEqual([...s.tokens.records.keys()], [current]);

  // The store's write fails after the put: nothing stored, the old key keeps working.
  await assert.rejects(
    s.settings.withBraveKey({ revision: 2, provider: "brave", braveKey: KEY }, (ref) => {
      s.settings.db.exec("UPDATE settings SET revision=revision+1");
      return s.settings.save(
        { revision: 2, provider: "brave", braveKey: KEY },
        {
          vaultRef: ref,
        },
      );
    }),
    { status: 409 },
  );
  assert.equal(s.settings.braveMarker(), current);
  assert.deepEqual([...s.tokens.records.keys()], [current]);
  assert.equal(s.count("credentials"), 0);

  // The write commits, then the callback throws (a refused restart): the stored
  // marker's record survives and the replaced one is gone.
  const committed = { revision: 3, provider: "brave", braveKey: KEY };
  await assert.rejects(
    s.settings.withBraveKey(committed, (vaultRef) => {
      s.settings.save(committed, { vaultRef });
      throw Object.assign(Error("restart"), { status: 409 });
    }),
    { status: 409 },
  );
  const after = s.settings.braveMarker();
  assert.notEqual(after, current);
  assert.deepEqual([...s.tokens.records.keys()], [after]);
  assert.equal(s.tokens.records.get(after).secret, KEY);

  // A vault that does not answer fails before anything is written.
  s.tokens.down = true;
  const before = s.settings.get();
  let wrote = false;
  await assert.rejects(
    s.settings.withBraveKey(
      { revision: before.revision, provider: "brave", braveKey: NEXT },
      () => (wrote = true),
    ),
    { status: 503 },
  );
  assert.equal(wrote, false);
  assert.deepEqual(s.settings.get(), before);
  assert.deepEqual([...s.tokens.records.keys()], [after]);
  s.tokens.down = false;

  // Removal: no put, the record and both rows go.
  s.settings.db.prepare("INSERT INTO credentials VALUES (1,?)").run(NEXT);
  s.tokens.log.length = 0;
  const removed = await s.save({
    revision: revision(s),
    provider: "brave",
    braveKey: null,
  });
  assert.deepEqual(s.tokens.log, [`remove ${after}`]);
  assert.equal(s.tokens.records.size, 0);
  assert.equal(s.count("credentials"), 0);
  assert.equal(s.count("brave_vault_ref"), 0);
  assert.equal(removed.hasBraveKey, false);
  for (const content of s.bytes()) assert.ok(!content.includes(NEXT));
  // Refused input costs no record.
  s.tokens.log.length = 0;
  await assert.rejects(
    s.settings.withBraveKey({ revision: 99, provider: "brave", braveKey: KEY }, () => 0),
    { status: 409 },
  );
  await assert.rejects(
    s.settings.withBraveKey(
      { revision: revision(s), provider: "x", braveKey: KEY },
      () => 0,
    ),
    { status: 400 },
  );
  assert.deepEqual(s.tokens.log, []);
});

test("the adapter moves and takes in; the database file keeps no copy", async (t) => {
  const s = setup(t);
  // A plaintext key, as file mode (or an older build) writes it.
  s.settings.save({ revision: 0, provider: "brave", braveKey: KEY });
  const adapter = s.settings.tokenStore();
  await checkTokenStoreAdapter(adapter, {
    kind: "brave",
    id: "brave",
    origin: "https://api.search.brave.com",
    placement: PLACEMENT,
    secret: KEY,
  });
  const ref = (await s.tokens.put(s.settings.braveBinding(), KEY)) ?? assert.fail();
  assert.equal(adapter.commit("brave", ref, NEXT), false);
  assert.equal(adapter.commit("brave", ref, KEY), true);
  adapter.settle();
  assert.equal(s.count("credentials"), 0);
  assert.deepEqual(adapter.markers(), [ref]);
  assert.equal(s.settings.get().braveKeyStorage, "vault");
  assert.equal(s.settings.resolve().key, DOOR_TOKEN);
  for (const content of s.bytes()) assert.ok(!content.includes(KEY));
  assert.equal(adapter.takeIn(ref, KEY), true);
  assert.deepEqual(adapter.markers(), []);
  assert.equal(s.settings.resolve().key, KEY);
});

test("the Perplexity copy is untouched by a Brave save", async (t) => {
  const s = setup(t);
  const router = s.connections.create({
    name: "OR",
    providerId: "openrouter",
    apiKey: "moved-words-for-a-test",
  });
  // The key move's marker in place of the key (model-key-vault.js).
  writePrivate(path.join(s.connections.directory, `${router.id}.json`), {
    vaultRefs: { main: randomUUID() },
  });
  const perplexity = { provider: "perplexity", connectionId: router.id };
  s.settings.save({ revision: 0, ...perplexity, perplexityKey: COPY });
  // A Brave key saved while Perplexity stays chosen.
  await s.save({ revision: 1, ...perplexity, braveKey: KEY });
  assert.ok(s.settings.braveMarker());
  assert.equal(s.settings.perplexityKey(router.id), COPY);
  assert.deepEqual(s.settings.resolve(), {
    provider: "perplexity",
    key: COPY,
    requiresPlugin: true,
  });
  const adapter = s.settings.tokenStore();
  assert.equal(adapter.takeIn(s.settings.braveMarker(), KEY), true);
  assert.equal(s.settings.perplexityKey(router.id), COPY);
});

test("a ref the vault answers malformed fails the save with 503 before anything is written", async (t) => {
  const s = setup(t);
  await s.save({ revision: 0, provider: "brave", braveKey: KEY });
  const old = s.settings.braveMarker();
  const before = s.settings.get();
  s.tokens.put = async () => "not-a-ref";
  let wrote = false;
  await assert.rejects(
    s.settings.withBraveKey(
      { revision: 1, provider: "brave", braveKey: NEXT },
      () => (wrote = true),
    ),
    { status: 503, code: "SSH_VAULT_UNREACHABLE" },
  );
  assert.equal(wrote, false);
  assert.deepEqual(s.settings.get(), before);
  assert.equal(s.settings.braveMarker(), old);
  assert.deepEqual([...s.tokens.records.keys()], [old]);
  assert.equal(s.count("credentials"), 0);
});

test("a plaintext key replaced through save by one the vault takes leaves no copy in the database file", async (t) => {
  const s = setup(t);
  // A plaintext key, as file mode (or an older build) writes it.
  s.settings.save({ revision: 0, provider: "brave", braveKey: KEY });
  assert.equal(s.count("credentials"), 1);
  await s.save({ revision: 1, provider: "brave", braveKey: NEXT });
  assert.equal(s.count("credentials"), 0);
  assert.equal(s.tokens.records.get(s.settings.braveMarker()).secret, NEXT);
  assert.equal(s.settings.get().braveKeyStorage, "vault");
  for (const content of s.bytes()) assert.ok(!content.includes(KEY));
});
