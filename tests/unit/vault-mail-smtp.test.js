import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { MAIL_RELAY_CODES } from "../../server/features/ssh/vault-mail-wire.js";
import { createSmtpSignIn } from "../../vault/mail-smtp.mjs";

const word = `pw "mail" {5} \\ ü ${randomUUID()}`;
const user = 'o "w" ner@example.com';
const sent = (step) => step.send.toString("latin1");
const run = (m, lines) => lines.map((l) => m.line(Buffer.from(l)));
const fail = (lines, starttls = false) =>
  run(createSmtpSignIn({ user, password: word, starttls }), lines).at(-1).fail;
const b64 = (text) => `${Buffer.from(text).toString("base64")}\r\n`;

test("TLS account: EHLO, AUTH PLAIN, EHLO again, and the EHLO answer for the client", () => {
  const m = createSmtpSignIn({ user, password: word, starttls: false });
  assert.equal(sent(m.line(Buffer.from("220 mx ready"))), "EHLO [127.0.0.1]\r\n");
  run(m, ["250-mx", "250-SIZE 1000", "250-STARTTLS"]);
  const auth = sent(m.line(Buffer.from("250 AUTH LOGIN PLAIN")));
  assert.match(auth, /^AUTH PLAIN [A-Za-z0-9+/=]+\r\n$/);
  assert.deepEqual(
    Buffer.from(auth.slice(11).trim(), "base64"),
    Buffer.from(`\0${user}\0${word}`),
  );
  assert.equal(sent(m.line(Buffer.from("235 2.7.0 ok"))), "EHLO [127.0.0.1]\r\n");
  run(m, ["250-mx", "250-SIZE 2000", "250-STARTTLS", "250-AUTH PLAIN", "250-PIPELINING"]);
  const { done } = m.line(Buffer.from("250 8BITMIME"));
  assert.equal(String(done.greeting), "220 agentpier ESMTP\r\n");
  assert.equal(
    String(done.ehlo),
    "250-mx\r\n250-SIZE 2000\r\n250-PIPELINING\r\n250 8BITMIME\r\n",
  );
});

test("AUTH LOGIN sends user and password as base64, byte for byte", () => {
  const long = "ü".repeat(512); // 1024 bytes
  for (const password of [word, long]) {
    const m = createSmtpSignIn({ user, password, starttls: false });
    run(m, ["220 mx", "250-mx"]);
    assert.equal(sent(m.line(Buffer.from("250 AUTH=LOGIN"))), "AUTH LOGIN\r\n");
    assert.equal(sent(m.line(Buffer.from("334 VXNlcm5hbWU6"))), b64(user));
    const pass = m.line(Buffer.from("334 UGFzc3dvcmQ6")).send;
    assert.deepEqual(
      Buffer.from(pass.toString("latin1").trim(), "base64"),
      Buffer.from(password),
    );
    assert.equal(pass.toString("latin1"), b64(password));
    assert.equal(sent(m.line(Buffer.from("235 ok"))), "EHLO [127.0.0.1]\r\n");
    assert.equal(String(m.line(Buffer.from("250 mx")).done.ehlo), "250 mx\r\n");
  }
});

test("STARTTLS: upgrade, EHLO again, mechanisms taken from the second reply only", () => {
  const m = createSmtpSignIn({ user, password: word, starttls: true });
  assert.equal(sent(m.line(Buffer.from("220 mx"))), "EHLO [127.0.0.1]\r\n");
  run(m, ["250-mx", "250-AUTH PLAIN"]);
  assert.equal(sent(m.line(Buffer.from("250 STARTTLS"))), "STARTTLS\r\n");
  assert.deepEqual(m.line(Buffer.from("220 2.0.0 go ahead")), { upgrade: true });
  assert.equal(sent(m.secured()), "EHLO [127.0.0.1]\r\n");
  assert.deepEqual(m.line(Buffer.from("250-mx")), {});
  assert.equal(sent(m.line(Buffer.from("250 AUTH login"))), "AUTH LOGIN\r\n");
  // Without a mechanism after the upgrade the one from before is not used.
  const n = createSmtpSignIn({ user, password: word, starttls: true });
  run(n, ["220 mx", "250-mx", "250-AUTH PLAIN", "250 STARTTLS", "220 go"]);
  n.secured();
  assert.deepEqual(n.line(Buffer.from("250 mx")), { fail: "refused" });
  // A partial cleartext reply sent before the upgrade is never used after it.
  const p = createSmtpSignIn({ user, password: word, starttls: true });
  run(p, ["220 mx", "250 STARTTLS", "220 go"]);
  assert.deepEqual(p.line(Buffer.from("250-AUTH PLAIN")), { fail: "tls-failed" });
  assert.deepEqual(p.secured(), { fail: "tls-failed" });
  assert.deepEqual(p.line(Buffer.from("250 mx")), { fail: "tls-failed" });
});

test("the EHLO answer drops unsafe lines and sanitizes the first one", () => {
  const finish = (lines) => {
    const m = createSmtpSignIn({ user, password: word, starttls: false });
    run(m, ["220 mx", "250 AUTH PLAIN", "235 ok"]);
    return run(m, lines).at(-1).done.ehlo.toString("latin1");
  };
  assert.equal(
    finish([
      "250-mx\x01",
      "250-SIZE 1\r\n250-INJECTED",
      `250-X${"a".repeat(600)}`,
      "250-ü",
      "250-starttls",
      "250-AUTH=LOGIN",
      "250 DSN",
    ]),
    "250-agentpier\r\n250 DSN\r\n",
  );
  // A dropped last line moves the final marker to the last kept one.
  assert.equal(
    finish(["250-mx", "250-SIZE 5", "250 STARTTLS"]),
    "250-mx\r\n250 SIZE 5\r\n",
  );
  // STARTTLS or AUTH as a word anywhere drops a line, the first one included.
  assert.equal(
    finish([
      "250-mx",
      "250-STARTTLS mx",
      "250- AUTH PLAIN",
      "250-  STARTTLS",
      "250-STARTTLS:",
      "250-X-AUTH LOGIN",
      "250-auth=login",
      "250 X",
    ]),
    "250-mx\r\n250 X\r\n",
  );
  assert.equal(finish(["250 AUTH PLAIN"]), "250 agentpier\r\n");
  assert.equal(finish(["250-STARTTLS", "250 SIZE 9"]), "250-agentpier\r\n250 SIZE 9\r\n");
  assert.equal(finish(["250 mx.auth.example"]), "250 agentpier\r\n");
  assert.equal(finish([`250 ${"m".repeat(600)}`]), "250 agentpier\r\n");
});

test("refusals", () => {
  assert.equal(fail(["554 go away"]), "refused");
  assert.equal(fail(["220 hi", "250 mx"]), "refused"); // no AUTH
  assert.equal(fail(["220 hi", "250-mx", "250 AUTH CRAM-MD5"]), "refused");
  assert.equal(fail(["220 hi", "250-mx", "250 AUTH PLAIN"], true), "tls-failed");
  assert.equal(
    fail(["220 hi", "250-mx", "250 STARTTLS", "454 not now"], true),
    "tls-failed",
  );
  assert.equal(
    fail(["220 hi", "250-mx", "250 AUTH PLAIN", "535 5.7.8 no"]),
    "auth-failed",
  );
  assert.equal(
    fail(["220 hi", "250-mx", "250 AUTH PLAIN", "454 4.7.0 later"]),
    "refused",
  );
  assert.equal(
    fail(["220 hi", "250-mx", "250 AUTH PLAIN", "235 ok", "421 bye"]),
    "refused",
  );
  assert.equal(fail(["220 hi", "hello there"]), "refused");
  assert.equal(fail(["220-a", ...Array(300).fill("220-a")]), "refused");
  assert.equal(fail(["220 hi", "501 bad"]), "refused");
  assert.equal(fail(["220 hi", ""]), "refused");
  assert.equal(fail(["220 hi", "250-mx", "251 AUTH PLAIN"]), "refused");
  const login = ["220 hi", "250 AUTH LOGIN", "334 VXNlcm5hbWU6"];
  assert.equal(fail([...login, "535 no"]), "auth-failed");
  assert.equal(fail([...login, "334 UGFzc3dvcmQ6", "535 no"]), "auth-failed");
  assert.equal(fail([...login, "334 UGFzc3dvcmQ6", "334 again"]), "refused");
  assert.equal(fail(["220 hi", "250 AUTH PLAIN", "334 "]), "refused");
  // Cleartext after the STARTTLS answer is never read as an answer.
  assert.equal(
    fail(["220 hi", "250 STARTTLS", "220 go", "250 AUTH PLAIN"], true),
    "tls-failed",
  );
  for (const code of ["auth-failed", "tls-failed", "refused"]) {
    assert.ok(MAIL_RELAY_CODES.includes(code));
  }
});

test("a fail sticks and secured() outside the upgrade wait fails refused", () => {
  const m = createSmtpSignIn({ user, password: word, starttls: false });
  assert.deepEqual(m.secured(), { fail: "refused" });
  assert.deepEqual(m.line(Buffer.from("220 mx")), { fail: "refused" });
  const t = createSmtpSignIn({ user, password: word, starttls: true });
  run(t, ["220 mx", "250 STARTTLS"]);
  assert.deepEqual(t.line(Buffer.from("454 no")), { fail: "tls-failed" });
  assert.deepEqual(t.secured(), { fail: "tls-failed" });
  assert.deepEqual(t.line(Buffer.from("220 go")), { fail: "tls-failed" });
  const d = createSmtpSignIn({ user, password: word, starttls: false });
  assert.ok(run(d, ["220 mx", "250 AUTH PLAIN", "235 ok", "250 mx"]).at(-1).done);
  assert.deepEqual(d.line(Buffer.from("250-mx")), { fail: "refused" });
  assert.deepEqual(d.secured(), { fail: "refused" });
  const e = createSmtpSignIn({ user, password: word, starttls: false });
  run(e, ["220 mx", "250 AUTH PLAIN", "235 ok", "250 mx"]);
  assert.deepEqual(e.secured(), { fail: "refused" });
});

test("no step ever holds the password outside the sign-in command", () => {
  const secret = Buffer.from(word);
  const plain = Buffer.from(`\0${user}\0${word}`).toString("base64");
  const encoded = Buffer.from(word).toString("base64");
  const flows = [
    [false, ["220 mx", "250 AUTH PLAIN"]],
    [false, ["220 mx", "250 AUTH LOGIN", "334 a", "334 b"]],
    [true, ["220 mx", "250 STARTTLS", "220 go", null, "250 AUTH PLAIN LOGIN"]],
  ];
  for (const [starttls, lines] of flows) {
    const m = createSmtpSignIn({ user, password: word, starttls });
    const steps = lines.map((l) => (l === null ? m.secured() : m.line(Buffer.from(l))));
    steps.push(
      ...run(m, ["235 ok", "250-mx", "250 AUTH PLAIN"]),
      m.line(Buffer.from("250")),
    );
    const sends = steps.filter((s) => s.send).map((s) => s.send);
    const carrying = sends.filter(
      (s) => s.includes(secret) || s.includes(plain) || s.includes(encoded),
    );
    assert.equal(carrying.length, 1);
    const expected = [`AUTH PLAIN ${plain}\r\n`, `${encoded}\r\n`].map((t) =>
      Buffer.from(t),
    );
    assert.ok(expected.some((b) => b.equals(carrying[0])));
    const done = steps.find((s) => s.done);
    assert.ok(done);
    for (const part of [done.done.greeting, done.done.ehlo]) {
      assert.equal(part.includes(secret), false);
      assert.equal(part.includes(Buffer.from(plain)), false);
    }
    for (const step of steps) {
      if (step.fail) assert.equal(JSON.stringify(step).includes(word), false);
    }
  }
});
