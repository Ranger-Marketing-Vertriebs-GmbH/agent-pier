// IMAP sign-in of the vault's mail relay, without a socket: fed the server's lines (and
// `secured()` once the TLS upgrade is done), it answers with one step: `{}` (wait),
// `{ send }`, `{ upgrade: true }`, `{ done: { greeting } }` or `{ fail: code }`. The
// greeting is the `* PREAUTH` line handed to AgentPier's mail library in place of the
// server's. Anything a state does not expect fails `refused` (clear text read while
// waiting for the TLS upgrade fails `tls-failed`); a fail sticks. No capability from
// before the TLS upgrade is kept. User and password are sent byte for
// byte: as AUTHENTICATE PLAIN or as synchronizing literals of LOGIN, so nothing is
// quoted. No socket, timer or log.

const token = /^[A-Za-z0-9][A-Za-z0-9=+.:_-]{0,63}$/;
const maxTokens = 128;
const untagged = /^\* /;
const bye = /^\* BYE(?: |$)/i;
const capability = /^\* CAPABILITY(?: (.*))?$/i;
const greeting = /^\* OK(?: |$)/i;
const tagged = /^(A[1-5]) (OK|NO|BAD)(?: |$)/i;

const bytes = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(String(value)));
const command = (text) => ({ send: Buffer.from(`${text}\r\n`, "latin1") });

export function createImapSignIn({ user, password, starttls, maxLines = 256 }) {
  const userBytes = bytes(user);
  const passwordBytes = bytes(password);
  let state = "greeting";
  let tag = "";
  let list = [];
  let lines = 0;
  let failed = null;
  // The LOGIN literals or the AUTHENTICATE PLAIN reply still to send on a `+`.
  let continuations = [];

  const fail = (code) => {
    failed = { fail: code };
    return failed;
  };
  const has = (name) => list.some((item) => item.toUpperCase() === name);
  const readCapabilities = (next) => {
    state = "capabilities";
    tag = next;
    list = [];
    return command(`${next} CAPABILITY`);
  };

  function signIn() {
    state = "sign-in";
    if (has("AUTH=PLAIN")) {
      const plain = Buffer.concat([Buffer.of(0), userBytes, Buffer.of(0), passwordBytes]);
      continuations = [Buffer.from(`${plain.toString("base64")}\r\n`, "latin1")];
      return command("A4 AUTHENTICATE PLAIN");
    }
    if (has("LOGINDISABLED")) return fail("refused");
    continuations = [
      Buffer.concat([userBytes, Buffer.from(` {${passwordBytes.length}}\r\n`, "latin1")]),
      Buffer.concat([passwordBytes, Buffer.from("\r\n", "latin1")]),
    ];
    return command(`A4 LOGIN {${userBytes.length}}`);
  }

  function capabilitiesRead() {
    if (tag === "A5") {
      const kept = list
        .filter((item) => token.test(item))
        .filter((item) => {
          const upper = item.toUpperCase();
          return upper !== "STARTTLS" && !upper.startsWith("COMPRESS=");
        })
        .slice(0, maxTokens);
      if (!kept.length) return fail("refused");
      state = "done";
      const text = `* PREAUTH [CAPABILITY ${kept.join(" ")}] agentpier\r\n`;
      return { done: { greeting: Buffer.from(text, "latin1") } };
    }
    if (tag === "A1" && starttls) {
      if (!has("STARTTLS")) return fail("tls-failed");
      state = "starttls";
      return command("A2 STARTTLS");
    }
    return signIn();
  }

  function step(text) {
    const answer = tagged.exec(text);
    switch (state) {
      case "greeting":
        return greeting.test(text) ? readCapabilities("A1") : fail("refused");
      case "capabilities": {
        if (answer) {
          return answer[1] === tag && answer[2].toUpperCase() === "OK"
            ? capabilitiesRead()
            : fail("refused");
        }
        if (bye.test(text) || !untagged.test(text)) return fail("refused");
        const listed = capability.exec(text);
        if (listed) list = (listed[1] ?? "").split(" ").filter(Boolean);
        return {};
      }
      case "starttls":
        if (answer?.[1] !== "A2") return fail("refused");
        if (answer[2].toUpperCase() !== "OK") return fail("tls-failed");
        state = "upgrade";
        return { upgrade: true };
      case "sign-in": {
        if (bye.test(text)) return fail("auth-failed");
        if (answer?.[1] === "A4") {
          const status = answer[2].toUpperCase();
          if (status === "OK") return readCapabilities("A5");
          return fail(status === "NO" ? "auth-failed" : "refused");
        }
        if (text.startsWith("+") && continuations.length)
          return { send: continuations.shift() };
        // Servers may send untagged lines such as `* CAPABILITY` before the answer.
        return untagged.test(text) ? {} : fail("refused");
      }
      case "upgrade":
        // Clear text after the STARTTLS answer is never read.
        return fail("tls-failed");
      default:
        return fail("refused");
    }
  }

  return {
    line(line) {
      if (failed) return failed;
      lines += 1;
      if (lines > maxLines) return fail("refused");
      return step(line.toString("latin1"));
    },
    secured() {
      if (failed) return failed;
      if (state !== "upgrade") return fail("refused");
      return readCapabilities("A3");
    },
  };
}
