import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { MAIL_RELAY_CODES } from "../../server/features/ssh/vault-mail-wire.js";
import { createImapSignIn } from "../../vault/mail-imap.mjs";
import { LineReader } from "../../vault/mail-lines.mjs";

const run = (machine, lines) => lines.map((l) => machine.line(Buffer.from(l)));
const word = `pw "mail" {5} \\ ü ${randomUUID()}`;
const user = 'o "w" ner@example.com';
const sent = (step) => step.send.toString("latin1");

test("LineReader yields lines, keeps the rest and bounds a line at 8 KiB", () => {
  const reader = new LineReader();
  reader.push(Buffer.from("a\r\nb\nc"));
  assert.equal(String(reader.next()), "a");
  assert.equal(String(reader.next()), "b");
  assert.equal(reader.next(), null);
  assert.equal(reader.pending, 1);
  assert.equal(String(reader.rest()), "c");
  assert.equal(reader.pending, 0);
  reader.push(Buffer.alloc(8192, 0x41));
  assert.equal(reader.next(), null);
  reader.push(Buffer.from("A"));
  assert.throws(() => reader.next(), { code: "LINE_TOO_LONG" });
});

test("LineReader joins a line split across chunks and refuses a long line that has an end", () => {
  const reader = new LineReader({ maxLineBytes: 8 });
  reader.push(Buffer.from("* O"));
  assert.equal(reader.next(), null);
  reader.push(Buffer.from("K\r"));
  assert.equal(reader.next(), null);
  reader.push(Buffer.from("\nrest"));
  assert.equal(String(reader.next()), "* OK");
  assert.equal(String(reader.rest()), "rest");
  reader.push(Buffer.from("123456789\r\n"));
  assert.throws(() => reader.next(), { code: "LINE_TOO_LONG" });
});

test("TLS account: CAPABILITY, AUTHENTICATE PLAIN, CAPABILITY again, PREAUTH greeting", () => {
  const m = createImapSignIn({ user, password: word, starttls: false });
  assert.equal(sent(m.line(Buffer.from("* OK hello"))), "A1 CAPABILITY\r\n");
  assert.deepEqual(m.line(Buffer.from("* CAPABILITY IMAP4rev1 AUTH=PLAIN ID")), {});
  assert.equal(sent(m.line(Buffer.from("A1 OK done"))), "A4 AUTHENTICATE PLAIN\r\n");
  const reply = m.line(Buffer.from("+ "));
  assert.deepEqual(
    Buffer.from(sent(reply).trim(), "base64"),
    Buffer.from(`\0${user}\0${word}`),
  );
  assert.equal(
    sent(m.line(Buffer.from("A4 OK [CAPABILITY IMAP4rev1 OLD] in"))),
    "A5 CAPABILITY\r\n",
  );
  m.line(
    Buffer.from("* CAPABILITY IMAP4rev1 STARTTLS COMPRESS=DEFLATE MOVE bad]token ID"),
  );
  assert.equal(
    String(m.line(Buffer.from("A5 OK done")).done.greeting),
    "* PREAUTH [CAPABILITY IMAP4rev1 MOVE ID] agentpier\r\n",
  );
});

test("the greeting keeps at most 128 valid tokens of the list read after the sign-in", () => {
  const m = createImapSignIn({ user, password: word, starttls: false });
  run(m, ["* OK", "* CAPABILITY IMAP4rev1 AUTH=PLAIN", "A1 OK", "+ "]);
  // Untagged lines before the tagged answer wait (servers send `* CAPABILITY` there).
  assert.deepEqual(m.line(Buffer.from("* CAPABILITY IMAP4rev1 OLD")), {});
  assert.equal(sent(m.line(Buffer.from("A4 OK in"))), "A5 CAPABILITY\r\n");
  const tokens = Array.from({ length: 200 }, (_, i) => `X${i}`);
  const long = "Y".repeat(65);
  m.line(Buffer.from(`* CAPABILITY ${long} ${tokens.join(" ")}`));
  assert.equal(
    String(m.line(Buffer.from("A5 OK")).done.greeting),
    `* PREAUTH [CAPABILITY ${tokens.slice(0, 128).join(" ")}] agentpier\r\n`,
  );
});

test("LOGIN carries user and password as literals, byte for byte", () => {
  const long = "ü".repeat(512); // 1024 bytes
  for (const password of [word, long]) {
    const m = createImapSignIn({ user, password, starttls: false });
    run(m, ["* OK hi", "* CAPABILITY IMAP4rev1"]);
    assert.equal(
      sent(m.line(Buffer.from("A1 OK"))),
      `A4 LOGIN {${Buffer.byteLength(user)}}\r\n`,
    );
    assert.deepEqual(
      m.line(Buffer.from("+ go")).send,
      Buffer.from(`${user} {${Buffer.byteLength(password)}}\r\n`),
    );
    assert.deepEqual(m.line(Buffer.from("+ go")).send, Buffer.from(`${password}\r\n`));
    assert.equal(sent(m.line(Buffer.from("A4 OK"))), "A5 CAPABILITY\r\n");
  }
});

test("STARTTLS: upgrade, capabilities read again, none kept from before", () => {
  const m = createImapSignIn({ user, password: word, starttls: true });
  run(m, ["* OK hi", "* CAPABILITY IMAP4rev1 STARTTLS LOGINDISABLED AUTH=PLAIN"]);
  assert.equal(sent(m.line(Buffer.from("A1 OK"))), "A2 STARTTLS\r\n");
  assert.deepEqual(m.line(Buffer.from("A2 OK begin")), { upgrade: true });
  assert.equal(sent(m.secured()), "A3 CAPABILITY\r\n");
  m.line(Buffer.from("* CAPABILITY IMAP4rev1")); // no AUTH=PLAIN after TLS
  assert.match(sent(m.line(Buffer.from("A3 OK"))), /^A4 LOGIN \{/);
});

test("refusals", () => {
  const fail = (lines, starttls = false) =>
    run(createImapSignIn({ user, password: word, starttls }), lines).at(-1).fail;
  assert.equal(fail(["* PREAUTH hi"]), "refused");
  assert.equal(fail(["* BYE busy"]), "refused");
  assert.equal(
    fail(["* OK", "* CAPABILITY IMAP4rev1 LOGINDISABLED", "A1 OK"]),
    "refused",
  );
  assert.equal(
    fail(["* OK", "* CAPABILITY IMAP4rev1 AUTH=PLAIN", "A1 OK"], true),
    "tls-failed",
  );
  assert.equal(
    fail(["* OK", "* CAPABILITY IMAP4rev1 STARTTLS", "A1 OK", "A2 NO"], true),
    "tls-failed",
  );
  assert.equal(
    fail(["* OK", "* CAPABILITY IMAP4rev1 STARTTLS", "A1 OK", "A2 BAD"], true),
    "tls-failed",
  );
  const login = ["* OK", "* CAPABILITY IMAP4rev1", "A1 OK", "+ ", "+ "];
  assert.equal(fail([...login, "A4 NO [AUTHENTICATIONFAILED] no"]), "auth-failed");
  assert.equal(fail([...login, "* BYE too many"]), "auth-failed");
  assert.equal(fail([...login, "A4 BAD"]), "refused");
  assert.equal(fail([...login, "+ again"]), "refused");
  assert.equal(fail(["* OK", "X9 OK spoofed"]), "refused");
  assert.equal(fail(["* OK", "A1 NO"]), "refused");
  assert.equal(fail(["* OK", "A1 BAD"]), "refused");
  assert.equal(fail(["* OK", "* BYE later"]), "refused");
  assert.equal(fail(["* OK", "+ "]), "refused");
  assert.equal(fail(["* OK", ""]), "refused");
  assert.equal(fail(["* OK", ...Array(300).fill("* NOOP")]), "refused");
  // Cleartext after the STARTTLS answer is never read as an answer.
  assert.equal(
    fail(["* OK", "* CAPABILITY IMAP4rev1 STARTTLS", "A1 OK", "A2 OK", "* OK"], true),
    "refused",
  );
  // The list read after the sign-in must not be empty.
  assert.equal(fail([...login, "A4 OK", "A5 OK"]), "refused");
  assert.equal(fail([...login, "A4 OK", "* CAPABILITY STARTTLS", "A5 OK"]), "refused");
  for (const code of ["auth-failed", "tls-failed", "refused"]) {
    assert.ok(MAIL_RELAY_CODES.includes(code));
  }
});

test("a fail sticks and secured() outside the upgrade wait fails refused", () => {
  const m = createImapSignIn({ user, password: word, starttls: false });
  assert.deepEqual(m.secured(), { fail: "refused" });
  assert.deepEqual(m.line(Buffer.from("* OK")), { fail: "refused" });
  const n = createImapSignIn({ user, password: word, starttls: false });
  assert.deepEqual(n.line(Buffer.from("* BYE")), { fail: "refused" });
  assert.deepEqual(n.line(Buffer.from("* OK")), { fail: "refused" });
  const t = createImapSignIn({ user, password: word, starttls: true });
  run(t, ["* OK", "* CAPABILITY IMAP4rev1 STARTTLS", "A1 OK"]);
  assert.deepEqual(t.line(Buffer.from("A2 NO")), { fail: "tls-failed" });
  assert.deepEqual(t.secured(), { fail: "tls-failed" });
  assert.deepEqual(t.line(Buffer.from("A2 OK")), { fail: "tls-failed" });
});

test("no step ever holds the password outside the sign-in command", () => {
  const secret = Buffer.from(word);
  const plain = Buffer.from(`\0${user}\0${word}`).toString("base64");
  const flows = [
    [false, ["* OK", "* CAPABILITY IMAP4rev1 AUTH=PLAIN", "A1 OK", "+ "]],
    [false, ["* OK", "* CAPABILITY IMAP4rev1", "A1 OK", "+ ", "+ "]],
    [
      true,
      [
        "* OK",
        "* CAPABILITY IMAP4rev1 STARTTLS",
        "A1 OK",
        "A2 OK",
        null,
        "A3 OK",
        "+ ",
        "+ ",
      ],
    ],
  ];
  for (const [starttls, lines] of flows) {
    const m = createImapSignIn({ user, password: word, starttls });
    const steps = lines.map((l) => (l === null ? m.secured() : m.line(Buffer.from(l))));
    steps.push(
      ...run(m, ["A4 OK", "* CAPABILITY IMAP4rev1 ID", "A5 OK"]),
      m.line(Buffer.from("* OK after")),
    );
    const sends = steps.filter((s) => s.send).map((s) => s.send);
    const carrying = sends.filter(
      (s) => s.includes(secret) || s.toString("latin1").startsWith(plain),
    );
    assert.equal(carrying.length, 1);
    const last = carrying[0];
    const isSignIn =
      last.equals(Buffer.from(`${word}\r\n`)) || last.equals(Buffer.from(`${plain}\r\n`));
    assert.ok(isSignIn);
    const done = steps.find((s) => s.done);
    assert.ok(done);
    assert.equal(done.done.greeting.includes(secret), false);
    assert.equal(done.done.greeting.includes(Buffer.from(plain)), false);
    for (const step of steps) {
      if (step.fail) assert.equal(JSON.stringify(step).includes(word), false);
    }
  }
});
