// SMTP sign-in of the vault's mail relay, without a socket: fed the server's lines (and
// `secured()` once the TLS upgrade is done), it answers with one step: `{}` (wait),
// `{ send }`, `{ upgrade: true }`, `{ done: { greeting, ehlo } }` or `{ fail: code }`.
// It acts on complete replies (`NNN-text` lines up to `NNN text` or `NNN`). The greeting
// and the filtered answer to the last EHLO are handed to AgentPier's mail library in
// place of the server's: only printable lines up to 512 bytes, never STARTTLS or AUTH.
// Anything a state does not expect fails `refused`; a fail sticks. No extension from
// before the TLS upgrade is kept. User and password are sent byte for byte as base64.
// No socket, timer or log.

const replyLine = /^([0-9]{3})(?:([- ])(.*))?$/s;
const printable = /^[\x20-\x7e]*$/;
const maxEhloLine = 512;
const ehlo = "EHLO [127.0.0.1]";
const greeting = "220 agentpier ESMTP\r\n";

const bytes = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(String(value)));
const command = (text) => ({ send: Buffer.from(`${text}\r\n`, "latin1") });
const keyword = (text) => text.split(/[ =]/, 1)[0].toUpperCase();

function mechanisms(texts) {
  const names = new Set();
  for (const text of texts) {
    if (keyword(text) !== "AUTH") continue;
    for (const name of text.slice(5).split(" ")) if (name) names.add(name.toUpperCase());
  }
  return names;
}

// The last EHLO reply as the mail library sees it: the first line (the server's name)
// always stays, replaced when not printable or too long; others are dropped then.
function ehloAnswer(lines) {
  const kept = [];
  lines.forEach(({ raw, text }, index) => {
    const safe = raw.length <= maxEhloLine && printable.test(raw);
    if (index === 0) kept.push(safe ? text : "agentpier");
    else if (safe && !["STARTTLS", "AUTH"].includes(keyword(text))) kept.push(text);
  });
  const text = kept
    .map((item, index) => `250${index === kept.length - 1 ? " " : "-"}${item}\r\n`)
    .join("");
  return Buffer.from(text, "latin1");
}

export function createSmtpSignIn({ user, password, starttls, maxLines = 256 }) {
  const userBytes = bytes(user);
  const passwordBytes = bytes(password);
  let state = "greeting";
  let reply = [];
  let lines = 0;
  let failed = null;

  const fail = (code) => {
    failed = { fail: code };
    return failed;
  };
  const sendEhlo = (next) => {
    state = next;
    return command(ehlo);
  };
  const base64 = (value) => command(value.toString("base64"));

  function signIn(texts) {
    const names = mechanisms(texts);
    state = "credentials";
    if (names.has("PLAIN")) {
      const plain = Buffer.concat([Buffer.of(0), userBytes, Buffer.of(0), passwordBytes]);
      return command(`AUTH PLAIN ${plain.toString("base64")}`);
    }
    if (!names.has("LOGIN")) return fail("refused");
    state = "login-user";
    return command("AUTH LOGIN");
  }

  function act(code, items) {
    const texts = items.map((item) => item.text);
    switch (state) {
      case "greeting":
        return code === "220" ? sendEhlo("first-ehlo") : fail("refused");
      case "first-ehlo":
        if (code !== "250") return fail("refused");
        if (!starttls) return signIn(texts);
        if (!texts.some((text) => keyword(text) === "STARTTLS"))
          return fail("tls-failed");
        state = "starttls";
        return command("STARTTLS");
      case "starttls":
        if (code !== "220") return fail("tls-failed");
        state = "upgrade";
        return { upgrade: true };
      case "secured-ehlo":
        return code === "250" ? signIn(texts) : fail("refused");
      case "login-user":
        if (code !== "334") return fail("refused");
        state = "login-password";
        return base64(userBytes);
      case "login-password":
        if (code === "334") {
          state = "credentials";
          return base64(passwordBytes);
        }
        return fail(code[0] === "5" ? "auth-failed" : "refused");
      case "credentials":
        if (code === "235") return sendEhlo("last-ehlo");
        return fail(code[0] === "5" ? "auth-failed" : "refused");
      case "last-ehlo":
        if (code !== "250") return fail("refused");
        state = "done";
        return {
          done: { greeting: Buffer.from(greeting, "latin1"), ehlo: ehloAnswer(items) },
        };
      default:
        return fail("refused");
    }
  }

  return {
    line(line) {
      if (failed) return failed;
      lines += 1;
      if (lines > maxLines) return fail("refused");
      const raw = line.toString("latin1");
      const parsed = replyLine.exec(raw);
      if (!parsed || (reply.length && parsed[1] !== reply[0].code))
        return fail("refused");
      reply.push({ code: parsed[1], raw, text: parsed[3] ?? "" });
      if (parsed[2] === "-") return {};
      const complete = reply;
      reply = [];
      return act(parsed[1], complete);
    },
    secured() {
      if (failed) return failed;
      if (state !== "upgrade") return fail("refused");
      return sendEhlo("secured-ehlo");
    },
  };
}
