// The email passwords of `vault.mjs export`: mail records read from the vault's key
// folder and written back as the password files the server's file backend reads.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { MailFiles } from "../../vault/mail-files.mjs";
import { SshPasswordStore } from "../../server/features/ssh/ssh-password-store.js";
import {
  mailLines,
  readVaultMail,
  writeVaultMail,
} from "../../scripts/vault-export-mail.mjs";

const word = `pw "mail" {5} \\ ü ${randomUUID()}`;
const owner = { uid: process.getuid(), gid: process.getgid() };
const options = { fs };

function folder(t) {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apv-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const server = (host) => ({ host, port: 993, security: "tls" });

function recordOf(accountId, revision, password = word) {
  return {
    accountId,
    revision,
    imap: server("imap.example.com"),
    smtp: { host: "smtp.example.com", port: 587, security: "starttls" },
    imapUser: "owner@example.com",
    smtpUser: "owner@example.com",
    password,
  };
}

// A key folder whose mail folder holds `records` as the vault daemon writes them, and a
// data folder whose mail catalog has `rows`.
function setUp(t, records, rows) {
  const root = folder(t);
  const keyFolder = path.join(root, "state", "501", "instance");
  const mail = new MailFiles({ root: path.join(keyFolder, "mail") });
  for (const record of records) assert.equal(mail.put(record), "stored");
  const real = path.join(root, "data");
  fs.mkdirSync(real, { mode: 0o700 });
  return { keyFolder, real, rows };
}

const row = (id, credentialRevision) => ({ id, credentialRevision, name: "Support" });

test("the current revision becomes the password file; the rest is dropped or kept aside", (t) => {
  const id = randomUUID();
  const revision = randomUUID();
  const older = randomUUID();
  const stranger = randomUUID();
  const strangerRevision = randomUUID();
  const strangerWord = `pw stranger ${randomUUID()}`;
  const { keyFolder, real, rows } = setUp(
    t,
    [
      recordOf(id, revision),
      recordOf(id, older, `pw older ${randomUUID()}`),
      recordOf(stranger, strangerRevision, strangerWord),
    ],
    [row(id, revision)],
  );
  const records = readVaultMail(fs, keyFolder);
  assert.equal(records.length, 3);
  const result = writeVaultMail(options, { real, owner, records, rows });
  const file = path.join(real, "mail/passwords", id, revision);
  assert.equal(fs.readFileSync(file, "utf8"), word);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  for (const directory of ["mail", "mail/passwords", `mail/passwords/${id}`])
    assert.equal(fs.statSync(path.join(real, directory)).mode & 0o777, 0o700);
  assert.deepEqual(result.written, [{ accountId: id, revision, file, aside: null }]);
  assert.equal(result.dropped, 1);
  assert.equal(result.orphans.length, 1);
  assert.deepEqual(result.missing, []);
  // Only the current revision is a password file.
  assert.deepEqual(fs.readdirSync(path.join(real, "mail/passwords", id)), [revision]);
  // The account the catalog does not know keeps its whole record, aside.
  const orphan = path.join(
    real,
    "mail/vault-export-orphans",
    `${stranger}.${strangerRevision}.json`,
  );
  assert.deepEqual(result.orphans, [orphan]);
  assert.equal(fs.statSync(orphan).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(orphan)).mode & 0o777, 0o700);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(orphan, "utf8")),
    recordOf(stranger, strangerRevision, strangerWord),
  );
  assert.equal(fs.existsSync(path.join(real, "mail/passwords", stranger)), false);
  // The file backend reads the exported password.
  const store = new SshPasswordStore({ root: path.join(real, "mail") });
  assert.equal(store.read(id, revision), word);
  const lines = mailLines(result).join("\n");
  assert.ok(!lines.includes(word));
  assert.ok(!lines.includes(strangerWord));
  assert.match(lines, /^Exported 1 email password\(s\)\./);
  assert.ok(lines.includes(`password of email account ${id}: ${file}`));
  assert.ok(lines.includes(orphan));
  assert.match(lines, /1 email password record\(s\) AgentPier no longer uses/);
});

test("a file in the mail folder that is no record stops the export", (t) => {
  const id = randomUUID();
  const revision = randomUUID();
  const { keyFolder } = setUp(t, [recordOf(id, revision)], []);
  const mail = path.join(keyFolder, "mail");
  // Temp files of an interrupted write are left out.
  fs.writeFileSync(path.join(mail, id, ".tmp-leftover"), word);
  assert.equal(readVaultMail(fs, keyFolder).length, 1);
  const cases = [
    // A record whose content names another revision.
    [
      path.join(mail, id, `${randomUUID()}.json`),
      (file) => fs.copyFileSync(recordFile(), file),
    ],
    [path.join(mail, id, "notes.txt"), (file) => fs.writeFileSync(file, word)],
    [path.join(mail, "not-an-account"), (file) => fs.mkdirSync(file)],
    [path.join(mail, randomUUID()), (file) => fs.writeFileSync(file, word)],
  ];
  function recordFile() {
    return path.join(mail, id, `${revision}.json`);
  }
  for (const [file, make] of cases) {
    make(file);
    assert.throws(
      () => readVaultMail(fs, keyFolder),
      (error) => {
        assert.equal(error.message, `${file} is not a vault mail record.`);
        assert.equal(error.message.includes(word), false);
        return true;
      },
    );
    fs.rmSync(file, { recursive: true });
  }
  // A link in place of the mail folder is never followed.
  const elsewhere = path.join(path.dirname(keyFolder), "elsewhere");
  fs.renameSync(mail, elsewhere);
  fs.symlinkSync(elsewhere, mail);
  assert.throws(() => readVaultMail(fs, keyFolder), /is not a directory/);
  fs.rmSync(mail);
  assert.deepEqual(readVaultMail(fs, keyFolder), []);
});

test("an existing password file is kept when identical and set aside when different", (t) => {
  const id = randomUUID();
  const revision = randomUUID();
  const { keyFolder, real, rows } = setUp(
    t,
    [recordOf(id, revision)],
    [row(id, revision)],
  );
  const store = new SshPasswordStore({ root: path.join(real, "mail") });
  store.write(id, revision, word);
  const records = readVaultMail(fs, keyFolder);
  const same = writeVaultMail(options, { real, owner, records, rows });
  assert.equal(same.written[0].aside, "kept");
  assert.equal(store.read(id, revision), word);
  const file = path.join(real, "mail/passwords", id, revision);
  const other = `pw other ${randomUUID()}`;
  fs.writeFileSync(file, other);
  const changed = writeVaultMail(options, { real, owner, records, rows });
  const { aside } = changed.written[0];
  assert.match(
    aside,
    new RegExp(
      `/mail/vault-export-orphans/${id}\\.${revision}\\.before-export-\\d+T\\d+Z$`,
    ),
  );
  assert.equal(fs.readFileSync(aside, "utf8"), other);
  assert.equal(fs.statSync(aside).mode & 0o777, 0o600);
  assert.equal(store.read(id, revision), word);
  const lines = mailLines(changed).join("\n");
  assert.ok(lines.includes(`the different file that was there is kept as ${aside}`));
  assert.equal(lines.includes(other), false);
});

test("a linked password folder is refused and nothing is written through it", (t) => {
  const id = randomUUID();
  const revision = randomUUID();
  const { keyFolder, real, rows } = setUp(
    t,
    [recordOf(id, revision)],
    [row(id, revision)],
  );
  const elsewhere = path.join(path.dirname(real), "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.mkdirSync(path.join(real, "mail"), { mode: 0o700 });
  fs.symlinkSync(elsewhere, path.join(real, "mail/passwords"));
  const records = readVaultMail(fs, keyFolder);
  assert.throws(
    () => writeVaultMail(options, { real, owner, records, rows }),
    /symlink or not a directory/,
  );
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("without catalog rows every record goes to the orphans", (t) => {
  const id = randomUUID();
  const revision = randomUUID();
  const { keyFolder, real } = setUp(t, [recordOf(id, revision)], []);
  const records = readVaultMail(fs, keyFolder);
  const result = writeVaultMail(options, { real, owner, records, rows: [] });
  assert.deepEqual(result.written, []);
  assert.equal(result.dropped, 0);
  assert.deepEqual(result.orphans, [
    path.join(real, "mail/vault-export-orphans", `${id}.${revision}.json`),
  ]);
  assert.equal(JSON.parse(fs.readFileSync(result.orphans[0], "utf8")).password, word);
  const lines = mailLines(result);
  assert.equal(lines[0], "Exported 0 email password(s).");
  assert.equal(lines.join("\n").includes(word), false);
});

test("an account whose current password is held nowhere is reported missing", (t) => {
  const id = randomUUID();
  const current = randomUUID();
  const older = randomUUID();
  const onFile = randomUUID();
  const onFileRevision = randomUUID();
  const without = randomUUID();
  const { keyFolder, real } = setUp(t, [recordOf(id, older)], []);
  const rows = [row(id, current), row(onFile, onFileRevision), row(without, null)];
  // One account's current password is still a file; one has no revision at all.
  new SshPasswordStore({ root: path.join(real, "mail") }).write(
    onFile,
    onFileRevision,
    word,
  );
  const records = readVaultMail(fs, keyFolder);
  const result = writeVaultMail(options, { real, owner, records, rows });
  assert.deepEqual(result.written, []);
  assert.equal(result.dropped, 1);
  assert.deepEqual(result.missing, [{ accountId: id, revision: current }]);
  const lines = mailLines(result);
  assert.ok(
    lines.includes(
      `password missing: email account ${id} (revision ${current}) is neither in the vault nor a file; enter its password again in AgentPier.`,
    ),
  );
  const text = lines.join("\n");
  assert.equal(text.includes(onFile), false);
  assert.equal(text.includes(without), false);
  assert.equal(text.includes(word), false);
});

test("a record of an account without a revision goes to the orphans, with a line", (t) => {
  const id = randomUUID();
  const revision = randomUUID();
  // A catalog restored without its password: the vault still holds a record.
  const { keyFolder, real } = setUp(t, [recordOf(id, revision)], []);
  const records = readVaultMail(fs, keyFolder);
  const result = writeVaultMail(options, { real, owner, records, rows: [row(id, null)] });
  const orphan = path.join(real, "mail/vault-export-orphans", `${id}.${revision}.json`);
  assert.deepEqual(result.written, []);
  assert.equal(result.dropped, 0);
  assert.deepEqual(result.orphans, [orphan]);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(orphan, "utf8")), recordOf(id, revision));
  assert.equal(fs.existsSync(path.join(real, "mail/passwords", id)), false);
  const lines = mailLines(result);
  assert.ok(lines.includes(`  ${orphan}`));
  assert.equal(lines.join("\n").includes(word), false);
});
