// The HTTP tokens of `vault.mjs export`: records read from the vault's state folder and
// written to the files the server's take-in (takeInExportedTokens) reads.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { takeInExportedTokens } from "../../server/features/ssh/vault-token-move.js";
import {
  readVaultTokens,
  tokenLines,
  writeVaultTokens,
} from "../../scripts/vault-export-tokens.mjs";

const SECRET = "made-up-export-secret-7f3a";

function folder(t) {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apv-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const owner = { uid: process.getuid(), gid: process.getgid() };
const options = { fs };

function recordOf(overrides = {}) {
  return {
    ref: randomUUID(),
    kind: "plane",
    origin: "https://plane.example",
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: SECRET,
    ...overrides,
  };
}

// A key folder with a tokens folder holding `records` as the vault writes them.
function keyFolderWith(t, records) {
  const keyFolder = path.join(folder(t), "501", "instance");
  const tokens = path.join(keyFolder, "tokens");
  fs.mkdirSync(tokens, { recursive: true, mode: 0o700 });
  for (const record of records)
    fs.writeFileSync(
      path.join(tokens, `${record.ref}.json`),
      JSON.stringify({ version: 1, ...record }),
      { mode: 0o600 },
    );
  return { keyFolder, tokens };
}

test("readVaultTokens reads sorted records and skips temp leftovers", (t) => {
  const records = [recordOf(), recordOf({ kind: "telegram" }), recordOf()];
  const { keyFolder, tokens } = keyFolderWith(t, records);
  fs.writeFileSync(path.join(tokens, ".tmp-leftover"), "partial");
  const read = readVaultTokens(fs, keyFolder);
  assert.deepEqual(
    read.map((record) => record.ref),
    records.map((record) => record.ref).sort(),
  );
  for (const record of read)
    assert.deepEqual(
      record,
      records.find((item) => item.ref === record.ref),
    );
  assert.deepEqual(readVaultTokens(fs, path.join(folder(t), "none")), []);
});

for (const [name, spoil] of [
  [
    "a link",
    (tokens, record) => {
      const elsewhere = path.join(path.dirname(tokens), "elsewhere.json");
      fs.renameSync(path.join(tokens, `${record.ref}.json`), elsewhere);
      fs.symlinkSync(elsewhere, path.join(tokens, `${record.ref}.json`));
      return path.join(tokens, `${record.ref}.json`);
    },
  ],
  [
    "a foreign file",
    (tokens) => {
      const file = path.join(tokens, "notes.txt");
      fs.writeFileSync(file, SECRET);
      return file;
    },
  ],
  [
    "a broken record",
    (tokens, record) => {
      const file = path.join(tokens, `${record.ref}.json`);
      fs.writeFileSync(file, JSON.stringify({ version: 1, ...record, kind: "Bad Kind" }));
      return file;
    },
  ],
  [
    "a record of another ref",
    (tokens, record) => {
      const file = path.join(tokens, `${randomUUID()}.json`);
      fs.writeFileSync(file, JSON.stringify({ version: 1, ...record }));
      return file;
    },
  ],
])
  test(`readVaultTokens stops at ${name}`, (t) => {
    const record = recordOf();
    const { keyFolder, tokens } = keyFolderWith(t, [record]);
    const file = spoil(tokens, record);
    assert.throws(
      () => readVaultTokens(fs, keyFolder),
      (error) => {
        assert.equal(error.message, `${file} is not a vault token record.`);
        assert.equal(error.message.includes(SECRET), false, "no secret");
        return true;
      },
    );
  });

test("readVaultTokens refuses a linked tokens folder", (t) => {
  const { keyFolder, tokens } = keyFolderWith(t, [recordOf()]);
  const elsewhere = path.join(path.dirname(keyFolder), "elsewhere");
  fs.renameSync(tokens, elsewhere);
  fs.symlinkSync(elsewhere, tokens);
  assert.throws(() => readVaultTokens(fs, keyFolder), /is not a directory/);
});

const exportFolder = (real) => path.join(real, "vault-export", "http-tokens");

test("writeVaultTokens writes 0600 files in 0700 folders the server's take-in accepts", async (t) => {
  const real = folder(t);
  const records = [recordOf(), recordOf({ kind: "speech" })];
  const { written } = writeVaultTokens(options, { real, owner, records });
  assert.deepEqual(
    written,
    records.map(({ ref, kind }) => ({
      ref,
      kind,
      file: path.join(exportFolder(real), `${ref}.json`),
      aside: null,
    })),
  );
  assert.equal(fs.statSync(path.join(real, "vault-export")).mode & 0o777, 0o700);
  assert.equal(fs.statSync(exportFolder(real)).mode & 0o777, 0o700);
  for (const [index, { file }] of written.entries()) {
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile());
    assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(stat.uid, owner.uid);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
      version: 1,
      ...records[index],
    });
  }
  assert.deepEqual(fs.readdirSync(exportFolder(real)).sort(), [
    ...records.map(({ ref }) => `${ref}.json`).sort(),
  ]);
  // Round trip: the server takes both in and deletes the files and folders.
  const taken = [];
  const adapter = (kind) => ({
    kind,
    takeIn: async (ref, secret) => {
      taken.push({ kind, ref, secret });
      return true;
    },
  });
  const warnings = [];
  const result = await takeInExportedTokens({
    dataDir: real,
    adapters: [adapter("plane"), adapter("speech")],
    log: { warn: (line) => warnings.push(line) },
  });
  assert.deepEqual(result, { taken: 2, left: [] });
  assert.deepEqual(warnings, []);
  assert.deepEqual(
    taken.sort((a, b) => a.ref.localeCompare(b.ref)),
    records
      .map(({ kind, ref, secret }) => ({ kind, ref, secret }))
      .sort((a, b) => a.ref.localeCompare(b.ref)),
  );
  assert.equal(fs.existsSync(path.join(real, "vault-export")), false);
});

test("writeVaultTokens makes existing export folders private and refuses a linked one", (t) => {
  const real = folder(t);
  fs.mkdirSync(exportFolder(real), { recursive: true, mode: 0o755 });
  fs.chmodSync(path.join(real, "vault-export"), 0o755);
  writeVaultTokens(options, { real, owner, records: [recordOf()] });
  assert.equal(fs.statSync(path.join(real, "vault-export")).mode & 0o777, 0o700);
  assert.equal(fs.statSync(exportFolder(real)).mode & 0o777, 0o700);

  const other = folder(t);
  const elsewhere = path.join(other, "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.mkdirSync(path.join(other, "vault-export"));
  fs.symlinkSync(elsewhere, exportFolder(other));
  assert.throws(
    () => writeVaultTokens(options, { real: other, owner, records: [recordOf()] }),
    /symlink/,
  );
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("a different file at the target is set aside, an identical one is kept", (t) => {
  const real = folder(t);
  const [same, different] = [recordOf(), recordOf()];
  fs.mkdirSync(exportFolder(real), { recursive: true, mode: 0o700 });
  const sameFile = path.join(exportFolder(real), `${same.ref}.json`);
  fs.writeFileSync(sameFile, `${JSON.stringify({ version: 1, ...same })}\n`, {
    mode: 0o600,
  });
  const sameInode = fs.statSync(sameFile).ino;
  const differentFile = path.join(exportFolder(real), `${different.ref}.json`);
  fs.writeFileSync(differentFile, "something else", { mode: 0o644 });
  const { written } = writeVaultTokens(options, {
    real,
    owner,
    records: [same, different].sort((a, b) => a.ref.localeCompare(b.ref)),
  });
  const bySame = written.find((entry) => entry.ref === same.ref);
  const byDifferent = written.find((entry) => entry.ref === different.ref);
  assert.equal(bySame.aside, "kept");
  assert.equal(fs.statSync(sameFile).ino, sameInode);
  assert.match(
    byDifferent.aside,
    new RegExp(
      `^${exportFolder(real)}/${different.ref}\\.json\\.before-export-\\d{8}T\\d+Z$`,
    ),
  );
  assert.equal(fs.readFileSync(byDifferent.aside, "utf8"), "something else");
  assert.equal(fs.statSync(byDifferent.aside).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(differentFile, "utf8")), {
    version: 1,
    ...different,
  });
});

test("tokenLines names refs, kinds and paths, never a secret", (t) => {
  const real = folder(t);
  const records = [recordOf(), recordOf({ kind: "telegram" })];
  const result = writeVaultTokens(options, { real, owner, records });
  result.written[1].aside = path.join(real, "aside-file");
  const text = tokenLines(result).join("\n");
  assert.match(text, /^Exported 2 HTTP token\(s\)\./);
  for (const { ref, kind, file } of result.written)
    assert.ok(text.includes(`  ${kind} token ${ref}: ${file}`));
  assert.ok(text.includes(path.join(real, "aside-file")));
  assert.match(text, /Start AgentPier once: it takes these files in and deletes them\./);
  assert.equal(text.includes(SECRET), false, "no secret");
  assert.deepEqual(tokenLines({ written: [] }), ["Exported 0 HTTP token(s)."]);
});

test("the export writes oauth records as version 2", async (t) => {
  const firstAccess = "plain-words-first-access";
  const firstRenewal = "plain-words-first-renewal";
  // As the vault stores it: record version 2, no placement (it is fixed).
  const stored = {
    version: 2,
    ref: randomUUID(),
    kind: "oauth",
    origin: "https://mcp.example.test",
    tokenEndpoint: "https://mcp.example.test/token",
    clientId: "agentpier-test-client",
    expiresAt: Date.now() + 3_600_000,
    generation: 3,
    state: "ok",
    access: firstAccess,
    refresh: firstRenewal,
  };
  const keyFolder = path.join(folder(t), "501", "instance");
  const tokens = path.join(keyFolder, "tokens");
  fs.mkdirSync(tokens, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(tokens, `${stored.ref}.json`), JSON.stringify(stored), {
    mode: 0o600,
  });
  const records = readVaultTokens(fs, keyFolder);
  assert.equal(records.length, 1);
  const real = folder(t);
  const result = writeVaultTokens(options, { real, owner, records });
  const file = path.join(exportFolder(real), `${stored.ref}.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), stored);
  const text = tokenLines(result).join("\n");
  for (const word of [firstAccess, firstRenewal])
    assert.equal(text.includes(word), false, "no token in the lines");
  // The server's take-in hands the whole record to the oauth adapter.
  const taken = [];
  const warnings = [];
  const outcome = await takeInExportedTokens({
    dataDir: real,
    adapters: [
      {
        kind: "oauth",
        takeIn: async (ref, secret, record) => {
          taken.push({ ref, secret, record });
          return true;
        },
      },
    ],
    log: { warn: (line) => warnings.push(line) },
  });
  assert.deepEqual(outcome, { taken: 1, left: [] });
  assert.deepEqual(warnings, []);
  assert.equal(taken[0].ref, stored.ref);
  assert.equal(taken[0].secret, undefined);
  assert.equal(taken[0].record.access, firstAccess);
  assert.equal(taken[0].record.refresh, firstRenewal);
  assert.equal(taken[0].record.state, "ok");
  assert.equal(fs.existsSync(path.join(real, "vault-export")), false);
});
