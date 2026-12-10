import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  MailFiles,
  maxMailPasswordBytes,
  maxMailRecords,
  maxMailRevisions,
  maxMailUserChars,
  parseMailRecord,
} from "../../vault/mail-files.mjs";

const base = fs.mkdtempSync("/tmp/apv-");
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const word = `pw "mail" {5} \\ ü ${randomUUID()}`;

function fresh(options = {}) {
  const root = fs.mkdtempSync(path.join(base, "m-"));
  return { root, files: new MailFiles({ root, ...options }) };
}

const record = (over = {}) => ({
  accountId: randomUUID(),
  revision: randomUUID(),
  imap: { host: "imap.example.com", port: 993, security: "tls" },
  smtp: { host: "smtp.example.com", port: 587, security: "starttls" },
  imapUser: "owner@example.com",
  smtpUser: "owner@example.com",
  password: word,
  ...over,
});

test("the limits are the documented ones", () => {
  assert.equal(maxMailRecords, 1000);
  assert.equal(maxMailRevisions, 8);
  assert.equal(maxMailPasswordBytes, 1024);
  assert.equal(maxMailUserChars, 320);
});

test("a record is stored 0600 and read back", () => {
  const { root, files } = fresh();
  const r = record();
  assert.equal(files.put(r), "stored");
  assert.deepEqual(files.get(r.accountId, r.revision), r);
  const file = path.join(root, r.accountId, `${r.revision}.json`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(root, r.accountId)).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: 1, ...r });
  assert.deepEqual(
    parseMailRecord(fs.readFileSync(file, "utf8"), r.accountId, r.revision),
    r,
  );
  assert.equal(
    parseMailRecord(fs.readFileSync(file, "utf8"), r.accountId, randomUUID()),
    null,
  );
  assert.equal(files.get(r.accountId, randomUUID()), null);
  assert.equal(files.count(), 1);
  assert.equal(new MailFiles({ root }).count(), 1);
});

test("a password given as UTF-8 bytes is stored as text", () => {
  const { files } = fresh();
  const r = record({ password: Buffer.from(word) });
  assert.equal(files.put(r), "stored");
  assert.equal(files.get(r.accountId, r.revision).password, word);
  assert.throws(() => files.put(record({ password: Buffer.from([0xff, 0xfe]) })), {
    code: "VAULT_MAIL_INVALID",
  });
});

test("the same binding is 'same' whatever the password; another binding conflicts", () => {
  const { files } = fresh();
  const r = record();
  files.put(r);
  assert.equal(files.put({ ...r, password: "a guess" }), "same");
  assert.equal(files.get(r.accountId, r.revision).password, word);
  for (const changed of [
    { imapUser: "other@example.com" },
    { smtpUser: "x@example.com" },
    { imap: { ...r.imap, port: 143 } },
    { smtp: { ...r.smtp, security: "tls" } },
  ])
    assert.throws(
      () => files.put({ ...r, ...changed }),
      (error) => {
        assert.equal(error.code, "VAULT_MAIL_CONFLICT");
        assert.doesNotMatch(error.message, /pw "mail"/);
        return true;
      },
    );
  assert.deepEqual(files.get(r.accountId, r.revision), r);
  assert.equal(files.count(), 1);
});

test("list names revisions and bindings, never the password", () => {
  const { files } = fresh();
  const r = record();
  files.put(r);
  const { password, accountId, ...listed } = r;
  assert.equal(password, word);
  assert.deepEqual(files.list(accountId), [listed]);
  assert.doesNotMatch(JSON.stringify(files.list(accountId)), /pw "mail"/);
  assert.deepEqual(files.list(randomUUID()), []);
  assert.deepEqual(files.list("../x"), []);
});

test("bounds: 1024 bytes, no NUL CR LF, tls or starttls only", () => {
  const { root, files } = fresh();
  assert.equal(files.put(record({ password: "x".repeat(1024) })), "stored");
  assert.equal(files.put(record({ imapUser: "u".repeat(320) })), "stored");
  for (const bad of [
    { password: "" },
    { password: "x".repeat(1025) },
    { password: "ü".repeat(513) },
    { password: "a\nb" },
    { password: "a\rb" },
    { password: "a\0b" },
    { password: 42 },
    { imapUser: "" },
    { imapUser: "u\r\nx" },
    { imapUser: "u\u0085x" },
    { imapUser: "u\u2028x" },
    { imapUser: "\ud800" },
    { smtpUser: "u".repeat(321) },
    { smtpUser: undefined },
    { accountId: "not-an-id" },
    { revision: randomUUID().toUpperCase() },
    { imap: { host: "imap.example.com", port: 993, security: "none" } },
    { smtp: { host: "bad host", port: 587, security: "tls" } },
    { imap: { host: "imap.example.com", port: 0, security: "tls" } },
    { smtp: { host: "smtp.example.com", port: 65536, security: "tls" } },
    { smtp: null },
  ])
    assert.throws(() => files.put(record(bad)), { code: "VAULT_MAIL_INVALID" });
  assert.equal(files.count(), 2);
  assert.equal(fs.readdirSync(root).length, 2);
});

test("8 revisions per account and the record limit", () => {
  const { files } = fresh();
  const accountId = randomUUID();
  for (let i = 0; i < 8; i += 1) files.put(record({ accountId }));
  assert.throws(() => files.put(record({ accountId })), { code: "VAULT_MAIL_LIMIT" });
  assert.equal(files.list(accountId).length, 8);
  const small = fresh({ maxRecords: 1 }).files;
  small.put(record());
  assert.throws(() => small.put(record()), { code: "VAULT_MAIL_LIMIT" });
  assert.equal(small.count(), 1);
});

test("remove takes one revision, all but one, or all", () => {
  const { root, files } = fresh();
  const accountId = randomUUID();
  const [r1, r2, r3] = [
    record({ accountId }),
    record({ accountId }),
    record({ accountId }),
  ];
  for (const r of [r1, r2, r3]) files.put(r);
  const other = record();
  files.put(other);
  assert.equal(files.remove(accountId, { revision: r1.revision }), 1);
  assert.equal(files.remove(accountId, { revision: r1.revision }), 0);
  assert.equal(files.remove(accountId, { keepRevision: r3.revision }), 1);
  assert.equal(files.get(r2.accountId, r2.revision), null);
  assert.deepEqual(
    files.list(accountId).map(({ revision }) => revision),
    [r3.revision],
  );
  assert.equal(files.remove(accountId), 1);
  assert.equal(files.remove(accountId), 0);
  assert.equal(fs.existsSync(path.join(root, accountId)), false);
  assert.deepEqual(files.get(other.accountId, other.revision), other);
  assert.equal(files.count(), 1);
  assert.throws(
    () => files.remove(accountId, { revision: r1.revision, keepRevision: r3.revision }),
    { code: "VAULT_MAIL_INVALID" },
  );
  assert.throws(() => files.remove("../x"), { code: "VAULT_MAIL_INVALID" });
  assert.throws(() => files.remove(accountId, { revision: "x" }), {
    code: "VAULT_MAIL_INVALID",
  });
});

test("a broken or foreign file is no record", () => {
  const { root, files } = fresh();
  const r = record();
  files.put(r);
  const file = path.join(root, r.accountId, `${r.revision}.json`);
  const text = fs.readFileSync(file, "utf8");
  const content = JSON.parse(text);
  for (const broken of [
    "{",
    JSON.stringify({ ...content, version: 2 }),
    JSON.stringify({ ...content, accountId: randomUUID() }),
    JSON.stringify({ ...content, password: undefined }),
  ])
    assert.equal(parseMailRecord(broken, r.accountId, r.revision), null);
  fs.writeFileSync(file, "{");
  assert.equal(files.get(r.accountId, r.revision), null);
  assert.equal(files.put(r), "stored");
  assert.deepEqual(files.get(r.accountId, r.revision), r);
  assert.equal(files.count(), 1);
});
