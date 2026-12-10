// SSH agent protocol server of one vault instance: lists, signs, removes, generates and
// imports keys held by KeyFiles, and stores, lists and removes SFTP password records
// held by PasswordFiles and mail password records held by MailFiles. No reply ever
// carries private-key material or a password. A connection is served only after it
// sent the installation's access key (access-gate.mjs); only the version is answered
// before that.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { signUserauth } from "../server/features/ssh/ssh-agent-keys.js";
import {
  AgentFrameReader,
  agentMessage,
  agentReply,
  encodeFrame,
  WireReader,
  wireString,
} from "../server/features/ssh/ssh-agent-protocol.js";
import {
  ACCESS_DENIED,
  ACCESS_EXTENSION,
  ACCESS_FIRST_MS,
} from "../server/features/ssh/vault-access-wire.js";
import { createAccessGate } from "./access-gate.mjs";
import { appendAudit } from "./audit.mjs";

const run = promisify(execFile);
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
const sshKeygen = "/usr/bin/ssh-keygen";
const maxMessage = 256 * 1024;
// The largest realistic key text (RSA-16384, OpenSSH format) is about 13 KiB. A larger
// text is refused before any parsing, which also bounds the time one import can take.
export const maxImportBytes = 32 * 1024;
export const defaultLimits = { maxConnections: 64, idleTimeoutMs: 60_000 };
// version@agentpier.dev: u32 protocol, string relay socket, string relay host key,
// u32 password records, string forwarder socket, u32 token records, string mail socket,
// u32 mail records. Tokens are managed on the forwarder socket only; the agent socket
// names it and counts them. Protocol 4
// adds the forwarder's own bounds for tokens of kind github, protocol 5 those for kind
// model-key, protocol 6 those for the service kinds (agent-telegram, deepgram, brave)
// and the WebSocket pass-through, protocol 7 the kind mcp-header with its bounds and
// forwards that name several of its refs, protocol 8 the kind oauth (OAuth logins the
// vault renews itself) with the headers AgentPier-Vault-Renew and
// AgentPier-Vault-Generation (the reply unchanged), protocol 9 the mail records and the
// mail relay socket; the reply gains the mail socket and the mail record count.
// Protocol 10 requires the installation's access key: a connection is served only after
// its access@agentpier.dev extension carried the key whose digest the enrollment names
// (version@agentpier.dev is answered before); the reply gains u32 digestKnown, 1 when
// the instance has a valid digest.
const protocolVersion = 10;

// The one reply to a connection that did not open with the key: the same for a wrong,
// a missing or no key at all. The connection ends after it.
const deniedReply = () =>
  encodeFrame(
    Buffer.concat([
      Buffer.from([agentMessage.EXTENSION_FAILURE]),
      wireString(ACCESS_DENIED),
    ]),
  );

function fingerprintOf(blob) {
  const digest = createHash("sha256").update(blob).digest("base64").replace(/=+$/, "");
  return `SHA256:${digest}`;
}

function extensionText(text) {
  return agentReply.extensionResponse(wireString(text));
}

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

// Reads the fields of one request in order: text fields (strict UTF-8, "" = absent where
// optional) and u32 numbers. Null when a field is missing or bytes follow the last one.
function fields(reader, kinds) {
  const values = [];
  for (const kind of kinds) {
    const value = kind === "u32" ? reader.u32() : reader.text();
    if (value === undefined) return null;
    values.push(value);
  }
  return reader.done ? values : null;
}

const identifier = /^[0-9a-f-]{36}$/;
const optional = (text) => (text === "" ? undefined : text);

async function generate(keyFiles) {
  keyFiles.assertRoom();
  const temp = fs.mkdtempSync(path.join(keyFiles.root, ".gen-"));
  try {
    fs.chmodSync(temp, 0o700);
    const file = path.join(temp, "key");
    await run(sshKeygen, ["-q", "-t", "ed25519", "-N", "", "-f", file]);
    return keyFiles.put(fs.readFileSync(file, "utf8"));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const mailEntry = ({ revision, imap, smtp, imapUser, smtpUser }) => [
  wireString(revision),
  wireString(imap.host),
  u32(imap.port),
  wireString(imap.security),
  wireString(imapUser),
  wireString(smtp.host),
  u32(smtp.port),
  wireString(smtp.security),
  wireString(smtpUser),
];

export function serveVault({
  server,
  keyFiles,
  auditFile,
  uid,
  instanceId,
  log = () => {},
  limits = defaultLimits,
  passwords = null,
  relay = null,
  tokens = null,
  forwarder = null,
  mail = null,
  mailRelay = null,
  // The digest of the installation's access key; null refuses every keyed request.
  accessDigest = null,
  // How long a connection may take to send the key before it is closed.
  firstFrameMs = ACCESS_FIRST_MS,
}) {
  const gate = createAccessGate({
    digest: accessDigest,
    kind: "agent",
    auditFile,
    uid,
    instanceId,
    log,
  });
  const audit = (action, blob) =>
    appendAudit(auditFile, { action, uid, instanceId, fingerprint: fingerprintOf(blob) });
  const auditPassword = (action, details) =>
    appendAudit(auditFile, { action, uid, instanceId, ...details });

  function stored({ blob, publicKey }, action) {
    audit(action, blob);
    return extensionText(publicKey);
  }

  function sign(reader) {
    const keyBlob = reader.string();
    const data = reader.string();
    const flags = reader.u32();
    if (keyBlob === undefined || data === undefined || flags === undefined)
      return agentReply.failure();
    const keyText = keyFiles.read(Buffer.from(keyBlob));
    if (keyText === null) return agentReply.failure();
    const signature = signUserauth(keyText, data, flags, {
      allowSha1: true,
      keyBlob: Buffer.from(keyBlob),
    });
    audit("sign", keyBlob);
    return agentReply.signature(signature);
  }

  // Every refused put is audited, so repeated tries stay visible; a put that changes
  // nothing ("same") is not. Ids are named only when they are ids.
  function putPassword(reader) {
    const values = fields(reader, [
      "text",
      "text",
      "text",
      "u32",
      "text",
      "text",
      "text",
    ]);
    const [accessId, revision, host, port, username, hostKey, secret] = values ?? [];
    const ids = {};
    if (identifier.test(accessId ?? "")) ids.accessId = accessId;
    if (identifier.test(revision ?? "")) ids.revision = revision;
    let result;
    try {
      if (!values) throw new Error("malformed");
      result = passwords.put({
        accessId,
        revision,
        host,
        port,
        username,
        hostKey,
        password: secret,
      });
    } catch (error) {
      auditPassword("password-put", { ...ids, outcome: "refused" });
      if (!values) return agentReply.failure();
      throw error;
    }
    if (result === "stored") auditPassword("password-put", { ...ids, outcome: "stored" });
    return agentReply.success();
  }

  function removePasswords(reader) {
    const values = fields(reader, ["text", "text", "text"]);
    if (!values) return agentReply.failure();
    const [accessId, revision, keepRevision] = values;
    const removed = passwords.remove(accessId, {
      revision: optional(revision),
      keepRevision: optional(keepRevision),
    });
    if (removed > 0) auditPassword("password-remove", { accessId, removed });
    return agentReply.success();
  }

  function listPasswords(reader) {
    const values = fields(reader, ["text"]);
    if (!values || !identifier.test(values[0])) return agentReply.failure();
    const entries = passwords.list(values[0]);
    return agentReply.extensionResponse(
      Buffer.concat([
        u32(entries.length),
        ...entries.flatMap(({ revision, host, port, username, hostKey }) => [
          wireString(revision),
          wireString(host),
          u32(port),
          wireString(username),
          wireString(hostKey),
        ]),
      ]),
    );
  }

  function password(name, reader) {
    if (!passwords) return agentReply.failure();
    if (name === "password-put@agentpier.dev") return putPassword(reader);
    if (name === "password-remove@agentpier.dev") return removePasswords(reader);
    if (name === "password-list@agentpier.dev") return listPasswords(reader);
    return agentReply.failure();
  }

  // Audited like putPassword: every refusal, never a put that changes nothing.
  function putMail(reader) {
    const values = fields(reader, [
      "text",
      "text",
      "text",
      "u32",
      "text",
      "text",
      "text",
      "u32",
      "text",
      "text",
      "text",
    ]);
    const [accountId, revision, imapHost, imapPort, imapSecurity, imapUser] =
      values ?? [];
    const [smtpHost, smtpPort, smtpSecurity, smtpUser, secret] = values?.slice(6) ?? [];
    const ids = {};
    if (identifier.test(accountId ?? "")) ids.accountId = accountId;
    if (identifier.test(revision ?? "")) ids.revision = revision;
    let result;
    try {
      if (!values) throw new Error("malformed");
      result = mail.put({
        accountId,
        revision,
        imap: { host: imapHost, port: imapPort, security: imapSecurity },
        smtp: { host: smtpHost, port: smtpPort, security: smtpSecurity },
        imapUser,
        smtpUser,
        password: secret,
      });
    } catch (error) {
      auditPassword("mail-put", { ...ids, outcome: "refused" });
      if (!values) return agentReply.failure();
      throw error;
    }
    if (result === "stored") auditPassword("mail-put", { ...ids, outcome: "stored" });
    return agentReply.success();
  }

  function removeMail(reader) {
    const values = fields(reader, ["text", "text", "text"]);
    if (!values) return agentReply.failure();
    const [accountId, revision, keepRevision] = values;
    const removed = mail.remove(accountId, {
      revision: optional(revision),
      keepRevision: optional(keepRevision),
    });
    if (removed > 0) auditPassword("mail-remove", { accountId, removed });
    return agentReply.success();
  }

  function listMail(reader) {
    const values = fields(reader, ["text"]);
    if (!values || !identifier.test(values[0])) return agentReply.failure();
    const entries = mail.list(values[0]);
    return agentReply.extensionResponse(
      Buffer.concat([u32(entries.length), ...entries.flatMap(mailEntry)]),
    );
  }

  function mailRequest(name, reader) {
    if (!mail) return agentReply.failure();
    if (name === "mail-put@agentpier.dev") return putMail(reader);
    if (name === "mail-remove@agentpier.dev") return removeMail(reader);
    if (name === "mail-list@agentpier.dev") return listMail(reader);
    return agentReply.failure();
  }

  async function extension(reader) {
    const name = reader.text();
    if (name === "version@agentpier.dev")
      return agentReply.extensionResponse(
        Buffer.concat([
          u32(protocolVersion),
          wireString(relay?.socket ?? ""),
          wireString(relay?.hostKey ?? ""),
          u32(passwords?.count() ?? 0),
          wireString(forwarder?.socket ?? ""),
          u32(tokens?.count() ?? 0),
          wireString(mailRelay?.socket ?? ""),
          u32(mail?.count() ?? 0),
          u32(gate.known ? 1 : 0),
        ]),
      );
    if (name?.startsWith("password-")) return password(name, reader);
    if (name?.startsWith("mail-")) return mailRequest(name, reader);
    if (name === "generate@agentpier.dev")
      return stored(await generate(keyFiles), "generate");
    if (name === "import@agentpier.dev") {
      const bytes = reader.string();
      if (bytes === undefined || bytes.length > maxImportBytes)
        return agentReply.failure();
      let text;
      try {
        text = strictUtf8.decode(bytes);
      } catch {
        return agentReply.failure();
      }
      return stored(keyFiles.put(text), "import");
    }
    return agentReply.failure();
  }

  async function handle(message) {
    const reader = new WireReader(message, 1);
    switch (message[0]) {
      case agentMessage.REQUEST_IDENTITIES:
        return agentReply.identities(
          keyFiles.list().map(({ blob }) => ({ keyBlob: blob, comment: "" })),
        );
      case agentMessage.SIGN_REQUEST:
        return sign(reader);
      case agentMessage.REMOVE_IDENTITY: {
        const blob = reader.string();
        if (blob === undefined || !keyFiles.remove(Buffer.from(blob)))
          return agentReply.failure();
        audit("remove", blob);
        return agentReply.success();
      }
      case agentMessage.EXTENSION:
        return extension(reader);
      default:
        return agentReply.failure();
    }
  }

  // What the access check makes of a message: null to serve it as usual (the version
  // at any time, anything once the connection is accepted), otherwise the reply and
  // whether it accepts the connection or ends it. Nothing of what was sent is kept.
  function admit(message, accepted) {
    const reader = new WireReader(message, 1);
    const name = message[0] === agentMessage.EXTENSION ? reader.text() : undefined;
    if (name === "version@agentpier.dev") return null;
    if (name === ACCESS_EXTENSION) {
      const key = reader.text();
      if (reader.done && gate.accepts(key))
        return { reply: agentReply.success(), accept: true };
    } else if (accepted) return null;
    gate.deny();
    return { reply: deniedReply(), end: true };
  }

  async function answer(message) {
    try {
      return await handle(message);
    } catch (error) {
      log(`request failed: ${error?.code ?? "unknown"}`);
      return agentReply.failure();
    }
  }

  // A failed accept (for example out of descriptors) must not end the daemon, which
  // serves every enrolled instance.
  server.on("error", (error) => log(`socket error: ${error?.code ?? "unknown"}`));
  server.maxConnections = limits.maxConnections;
  server.on("connection", (socket) => {
    const frames = new AgentFrameReader({ maxMessage });
    const pending = [];
    let busy = false;
    let accepted = false;
    let ended = false;
    socket.setTimeout(limits.idleTimeoutMs, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    // A connection that has not sent the key in time is closed; it is not audited.
    const deadline = setTimeout(() => socket.destroy(), firstFrameMs);
    socket.on("close", () => clearTimeout(deadline));
    const drained = () =>
      new Promise((resolve) => {
        const done = () => {
          socket.off("drain", done);
          socket.off("close", done);
          resolve();
        };
        socket.on("drain", done);
        socket.on("close", done);
      });
    // One request at a time, in order: nothing more is read while a request is in flight
    // or while its reply has not left, so a client that sends without reading holds at
    // most one read chunk and one reply in the daemon. Between two requests the daemon
    // returns to the event loop, so one connection's queue of slow requests (an
    // RSA-16384 signature takes a while) does not hold the other connections.
    async function work() {
      busy = true;
      socket.pause();
      while (pending.length > 0 && !socket.destroyed) {
        const message = pending.shift();
        const gated = admit(message, accepted);
        if (gated?.end) {
          ended = true;
          pending.length = 0;
          socket.end(gated.reply);
          break;
        }
        if (gated?.accept) {
          accepted = true;
          clearTimeout(deadline);
        }
        const reply = gated ? gated.reply : await answer(message);
        if (socket.destroyed) break;
        if (!socket.write(reply)) await drained();
        if (pending.length > 0) await new Promise(setImmediate);
      }
      busy = false;
      if (!socket.destroyed && !ended) socket.resume();
    }
    socket.on("data", (chunk) => {
      if (ended) return;
      try {
        pending.push(...frames.push(chunk));
      } catch {
        socket.destroy();
        return;
      }
      if (!busy && pending.length > 0) work();
    });
  });
}
