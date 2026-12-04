import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ssh2 from "ssh2";
import {
  maxHostKeyBytes,
  maxPasswordBytes,
  maxPasswords,
  maxRevisions,
  PasswordFiles,
} from "../../vault/password-files.mjs";
import { ed25519KeyText } from "../helpers/openssh-key-text.js";

const base = fs.mkdtempSync("/tmp/apv-");
process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));

const hostKey = `ssh-ed25519 ${ssh2.utils
  .parseKey(ed25519KeyText())
  .getPublicSSH()
  .toString("base64")}`;
const id = randomUUID();

function fresh(options = {}) {
  const root = fs.mkdtempSync(path.join(base, "p-"));
  return { root, files: new PasswordFiles({ root, ...options }) };
}

function recordOf(overrides = {}) {
  return {
    accessId: id,
    revision: randomUUID(),
    host: "sftp.example.test",
    port: 22,
    username: "deploy",
    hostKey,
    password: "s3cret-marker-password",
    ...overrides,
  };
}

const mode = (file) => fs.statSync(file).mode & 0o777;

test("the limits are the documented ones", () => {
  assert.equal(maxPasswords, 1000);
  assert.equal(maxRevisions, 8);
  assert.equal(maxPasswordBytes, 65536);
  assert.equal(maxHostKeyBytes, 16384);
});

test("put stores a 0600 record in a 0700 folder and get returns it", () => {
  const { root, files } = fresh();
  const record = recordOf();
  assert.equal(files.put(record), "stored");
  const file = path.join(root, id, `${record.revision}.json`);
  assert.equal(mode(file), 0o600);
  assert.equal(mode(path.join(root, id)), 0o700);
  assert.equal(mode(root), 0o700);
  assert.deepEqual(files.get(id, record.revision), record);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: 1, ...record });
  assert.equal(files.get(id, randomUUID()), null);
  assert.equal(files.get("nope", record.revision), null);
  assert.equal(files.count(), 1);
  assert.deepEqual(
    fs.readdirSync(path.join(root, id)).filter((name) => name.startsWith(".")),
    [],
  );
});

test("an existing pair answers by its binding only: same binding is 'same', another is a conflict", () => {
  const { root, files } = fresh();
  const record = recordOf();
  files.put(record);
  const file = path.join(root, id, `${record.revision}.json`);
  const before = fs.statSync(file);
  assert.equal(files.put({ ...record }), "same");
  // The reply never depends on the stored password: another password with the same
  // binding is "same" too, and the record keeps the original password.
  assert.equal(files.put({ ...record, password: "a guess" }), "same");
  assert.equal(files.put({ ...record, password: Buffer.from("another guess") }), "same");
  assert.deepEqual(files.get(id, record.revision), record);
  const after = fs.statSync(file);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  for (const change of [
    { host: "other.test" },
    { port: 2222 },
    { username: "other" },
    {
      hostKey: `ssh-ed25519 ${ssh2.utils
        .parseKey(ed25519KeyText())
        .getPublicSSH()
        .toString("base64")}`,
    },
  ])
    assert.throws(
      () => files.put({ ...record, ...change }),
      (error) => {
        assert.equal(error.code, "VAULT_PASSWORD_CONFLICT");
        assert.ok(!error.message.includes(record.password));
        assert.ok(!error.message.includes(record.host));
        return true;
      },
    );
  assert.deepEqual(files.get(id, record.revision), record);
  assert.equal(fs.statSync(file).ino, before.ino);
});

test("count stays right across put, remove and a restart on the same root", () => {
  const { root, files } = fresh();
  const [a, b, c] = [recordOf(), recordOf(), recordOf({ accessId: randomUUID() })];
  for (const record of [a, b, c]) files.put(record);
  files.put(a);
  assert.equal(files.count(), 3);
  // A broken file replaced by a put is still one record.
  fs.writeFileSync(path.join(root, id, `${a.revision}.json`), "{");
  files.put(a);
  assert.equal(files.count(), 3);
  assert.throws(() => files.put({ ...b, host: "other.test" }), {
    code: "VAULT_PASSWORD_CONFLICT",
  });
  assert.equal(files.count(), 3);
  assert.equal(new PasswordFiles({ root }).count(), 3);
  files.remove(id, { revision: a.revision });
  assert.equal(files.count(), 2);
  files.remove(id, { revision: a.revision });
  assert.equal(files.count(), 2);
  files.remove(id);
  assert.equal(files.count(), 1);
  const again = new PasswordFiles({ root });
  assert.equal(again.count(), 1);
  again.put(recordOf());
  assert.equal(again.count(), 2);
  again.remove(c.accessId);
  assert.equal(again.count(), 1);
});

test("list names revisions and bindings, never the password", () => {
  const { files } = fresh();
  const records = [recordOf(), recordOf({ port: 2200 }), recordOf()];
  for (const record of records) files.put(record);
  files.put(recordOf({ accessId: randomUUID() }));
  const listed = files.list(id);
  assert.deepEqual(
    listed,
    records
      .map(({ revision, host, port, username, hostKey: key }) => ({
        revision,
        host,
        port,
        username,
        hostKey: key,
      }))
      .sort((a, b) => (a.revision < b.revision ? -1 : 1)),
  );
  assert.ok(!JSON.stringify(files.list(id)).includes(records[0].password));
  assert.deepEqual(files.list(randomUUID()), []);
  assert.deepEqual(files.list("../x"), []);
  assert.equal(files.count(), 4);
});

test("a 64 KiB UTF-8 password is stored byte for byte; invalid UTF-8 is refused", () => {
  const { root, files } = fresh();
  const tail = "pä ss'\"%\\ 🔑";
  const password = `${"x".repeat(maxPasswordBytes - Buffer.byteLength(tail))}${tail}`;
  assert.equal(Buffer.byteLength(password), 65536);
  const record = recordOf({ password });
  assert.equal(files.put(record), "stored");
  assert.equal(files.get(id, record.revision).password, password);
  const before = fs.readdirSync(path.join(root, id));
  for (const bad of [`${password}x`, Buffer.from([0xff]), "", "\ud800", Buffer.alloc(0)])
    assert.throws(() => files.put(recordOf({ password: bad })), {
      code: "VAULT_PASSWORD_INVALID",
    });
  assert.deepEqual(fs.readdirSync(path.join(root, id)), before);
  // Bytes of valid UTF-8 are taken and stored as their text.
  const bytes = recordOf({ password: Buffer.from(tail) });
  files.put(bytes);
  assert.equal(files.get(id, bytes.revision).password, tail);
});

test("records over 1000 per instance or 8 revisions per access are refused", () => {
  const { files } = fresh({ maxPasswords: 3 });
  for (let index = 0; index < 3; index++) files.put(recordOf({ accessId: randomUUID() }));
  assert.throws(() => files.put(recordOf({ accessId: randomUUID() })), {
    code: "VAULT_PASSWORD_LIMIT",
  });
  const many = fresh();
  const revisions = [];
  for (let index = 0; index < 8; index++) {
    const record = recordOf();
    revisions.push(record);
    many.files.put(record);
  }
  assert.throws(() => many.files.put(recordOf()), { code: "VAULT_PASSWORD_LIMIT" });
  // A record already held is still accepted at the limit.
  assert.equal(many.files.put(revisions[0]), "same");
  assert.equal(many.files.list(id).length, 8);
});

test("remove deletes one revision, all but one, or all, and counts them", () => {
  const { root, files } = fresh();
  const [r1, r2, r3] = [recordOf(), recordOf(), recordOf()];
  for (const record of [r1, r2, r3]) files.put(record);
  const other = recordOf({ accessId: randomUUID() });
  files.put(other);
  assert.equal(files.remove(id, { revision: r1.revision }), 1);
  assert.equal(files.remove(id, { revision: r1.revision }), 0);
  assert.equal(files.remove(id, { keepRevision: r3.revision }), 1);
  assert.deepEqual(
    files.list(id).map(({ revision }) => revision),
    [r3.revision],
  );
  assert.equal(files.remove(id), 1);
  assert.equal(files.remove(id), 0);
  assert.equal(fs.existsSync(path.join(root, id)), false);
  assert.deepEqual(files.get(other.accessId, other.revision), other);
  assert.equal(files.count(), 1);
  assert.throws(
    () => files.remove(id, { revision: r1.revision, keepRevision: r3.revision }),
    { code: "VAULT_PASSWORD_INVALID" },
  );
  assert.throws(() => files.remove("../x"), { code: "VAULT_PASSWORD_INVALID" });
  assert.throws(() => files.remove(id, { revision: "x" }), {
    code: "VAULT_PASSWORD_INVALID",
  });
});

test("invalid fields are refused before anything is written", () => {
  const { root, files } = fresh();
  const dss = `ssh-dss ${Buffer.concat([
    Buffer.from([0, 0, 0, 7]),
    Buffer.from("ssh-dss"),
    Buffer.alloc(40, 1),
  ]).toString("base64")}`;
  for (const change of [
    { accessId: "not-an-id" },
    { accessId: id.toUpperCase() },
    { revision: `${randomUUID()}x` },
    { revision: "../../../../../../../../../../../etc" },
    { port: 0 },
    { port: 65536 },
    { port: "22" },
    { port: 22.5 },
    { host: "" },
    { host: "a host" },
    { host: "host\nname" },
    { host: "h".repeat(254) },
    { host: "a/b" },
    { host: "-oX" },
    { host: "user@h" },
    { host: "a..b" },
    { host: "a-.b" },
    { host: "_h" },
    { host: `${"a".repeat(64)}.test` },
    { username: "-x" },
    { username: "" },
    { username: "a b" },
    { hostKey: "ssh-ed25519 AAAA" },
    { hostKey: "nonsense" },
    { hostKey: dss },
    { hostKey: `${hostKey} ${"c".repeat(maxHostKeyBytes)}` },
    { password: undefined },
    { password: 42 },
  ])
    assert.throws(
      () => files.put(recordOf(change)),
      (error) => {
        assert.equal(error.code, "VAULT_PASSWORD_INVALID");
        return true;
      },
    );
  assert.throws(() => files.put(null), { code: "VAULT_PASSWORD_INVALID" });
  assert.deepEqual(fs.readdirSync(root), []);
  assert.equal(files.count(), 0);
});

test("a broken record file is not listed and a put replaces it", () => {
  const { root, files } = fresh();
  const record = recordOf();
  files.put(record);
  const file = path.join(root, id, `${record.revision}.json`);
  fs.writeFileSync(file, '{"version":1,"accessId":');
  assert.deepEqual(files.list(id), []);
  assert.equal(files.get(id, record.revision), null);
  assert.equal(files.put(record), "stored");
  assert.deepEqual(files.get(id, record.revision), record);
  // A record whose fields do not match its path is broken too.
  fs.writeFileSync(
    file,
    JSON.stringify({ version: 1, ...record, accessId: randomUUID() }),
  );
  assert.equal(files.get(id, record.revision), null);
  assert.equal(files.put(record), "stored");
  assert.equal(mode(file), 0o600);
});

test("hosts follow the server's endpoint rule: names and IP addresses", () => {
  const { files } = fresh();
  for (const host of ["192.0.2.10", "::1", "2001:db8::1", "a", "files-1.example.test"])
    assert.equal(files.put(recordOf({ host })), "stored");
});
