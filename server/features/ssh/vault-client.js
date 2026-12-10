// Client of the vault daemon's SSH agent socket: one connection per call, one request,
// one reply; for a vault of protocol 10 or newer the access frame with the
// installation's key goes first on the same connection. Errors name what failed and
// never carry the key, the request or the reply payload.
import net from "node:net";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  WireReader,
  wireString,
} from "./ssh-agent-protocol.js";
import { codedError } from "./ssh-agent-shared.js";
import { ACCESS_DENIED, ACCESS_EXTENSION, ACCESS_PROTOCOL } from "./vault-access-wire.js";

const maxReply = 256 * 1024;

/** A vault socket that does not answer (also vault-token-client.js, vault-fetch.js). */
export const unreachable = () =>
  codedError("SSH_VAULT_UNREACHABLE", "The SSH key vault is not reachable");
const refused = () => codedError("SSH_VAULT_REFUSED", "The SSH key vault refused");

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

// A port the wire can carry; anything else goes as 0, which the vault refuses.
const wirePort = (port) =>
  Number.isInteger(port) && port >= 0 && port <= 0xffffffff ? port : 0;
// The vault keeps at most 8 revisions per access or mail account.
const maxListed = 64;

const isFailure = (frame) => frame[0] === agentMessage.FAILURE;
const isSuccess = (frame) => frame[0] === agentMessage.SUCCESS;

// A vault of protocol 10 or newer answers a connection without the installation's key
// with EXTENSION_FAILURE and the text access-denied, and then closes it.
function isDenied(frame) {
  if (frame[0] !== agentMessage.EXTENSION_FAILURE) return false;
  const reader = new WireReader(frame, 1);
  return reader.text() === ACCESS_DENIED && reader.done;
}

const accessDenied = () =>
  codedError(
    "SSH_VAULT_ACCESS_DENIED",
    "The key vault refused this installation's access key",
  );

export class VaultClient {
  // `access`, the instance's VaultAccess (vault-access.js), makes every request but the
  // version keyed for a vault that requires the key; without it requests go unkeyed.
  constructor({ socket, timeoutMs = 5000, access = null }) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    this.access = access;
  }

  // Sends the payloads on one connection and resolves with the first `count` reply
  // frames, or with the first alone when `last(frame)` says no more will follow.
  #exchange(payloads, count = 1, last = () => false) {
    return new Promise((resolve, reject) => {
      const client = net.connect(this.socket);
      const reader = new AgentFrameReader({ maxMessage: maxReply });
      const frames = [];
      let settled = false;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.destroy();
        if (error) reject(error);
        else resolve(result);
      };
      const timer = setTimeout(() => finish(unreachable()), this.timeoutMs);
      client.on("error", () => finish(unreachable()));
      client.on("close", () => finish(unreachable()));
      client.on("connect", () => client.write(Buffer.concat(payloads.map(encodeFrame))));
      client.on("data", (chunk) => {
        try {
          frames.push(...reader.push(chunk));
        } catch {
          finish(refused());
          return;
        }
        if (frames.length >= count || (frames.length > 0 && last(frames[0])))
          finish(null, frames.slice(0, count));
      });
    });
  }

  // One request without the key; a vault that wants it refuses.
  async #plain(payload) {
    const [reply] = await this.#exchange([payload]);
    if (isDenied(reply)) throw accessDenied();
    return reply;
  }

  // The access frame and the request on one connection. A vault older than protocol 10
  // answers the unknown extension with FAILURE and serves the request: its answer is
  // the second reply, and the access learns the vault's protocol again.
  async #keyed(key, payload) {
    const [first, second] = await this.#exchange(
      [this.#extension(ACCESS_EXTENSION, key), payload],
      2,
      (frame) => !isSuccess(frame) && !isFailure(frame),
    );
    if (isSuccess(first)) return second;
    if (isFailure(first)) {
      this.access.refresh().catch(() => {});
      return second;
    }
    if (isDenied(first)) throw accessDenied();
    throw refused();
  }

  // Sends one request payload and resolves with its reply frame; keyed through the
  // access unless `unkeyed` (the version, which every vault answers without the key).
  async #call(payload, { unkeyed = false } = {}) {
    if (!this.access || unkeyed) return this.#plain(payload);
    if (this.access.protocol === null) await this.access.refresh();
    return this.access.run((key) => {
      if (key) return this.#keyed(key, payload);
      // A vault that requires the key while this server has none usable (its folder
      // is broken) would only refuse: nothing is sent. The re-probe of run() reads
      // the key again, so a repaired folder works on the next try.
      if (this.access.protocol >= ACCESS_PROTOCOL) throw accessDenied();
      return this.#plain(payload);
    });
  }

  // The reply must start with `type`; the agent FAILURE byte and anything else refuse.
  async #expect(payload, type, options) {
    const reply = await this.#call(payload, options);
    if (reply[0] !== type) throw refused();
    return new WireReader(reply, 1);
  }

  #extension(name, ...args) {
    return Buffer.concat([
      Buffer.from([agentMessage.EXTENSION]),
      wireString(name),
      ...args.map((arg) => (Buffer.isBuffer(arg) ? arg : wireString(arg))),
    ]);
  }

  async #extensionText(name, ...args) {
    const reader = await this.#expect(
      Buffer.concat([
        Buffer.from([agentMessage.EXTENSION]),
        wireString(name),
        ...args.map(wireString),
      ]),
      agentMessage.EXTENSION_RESPONSE,
    );
    const text = reader.text();
    if (text === undefined) throw refused();
    return text;
  }

  /** The public key blobs the vault holds. */
  async identities() {
    const reader = await this.#expect(
      Buffer.from([agentMessage.REQUEST_IDENTITIES]),
      agentMessage.IDENTITIES_ANSWER,
    );
    const count = reader.u32();
    if (count === undefined || count > maxReply) throw refused();
    const blobs = [];
    for (let index = 0; index < count; index += 1) {
      const blob = reader.string();
      if (blob === undefined || reader.string() === undefined) throw refused();
      blobs.push(Buffer.from(blob));
    }
    return blobs;
  }

  /** The agent signature blob (string algorithm, string signature). */
  async sign(blob, data, flags = 0) {
    const reader = await this.#expect(
      Buffer.concat([
        Buffer.from([agentMessage.SIGN_REQUEST]),
        wireString(blob),
        wireString(data),
        u32(flags),
      ]),
      agentMessage.SIGN_RESPONSE,
    );
    const signature = reader.string();
    if (signature === undefined) throw refused();
    return Buffer.from(signature);
  }

  async remove(blob) {
    await this.#expect(
      Buffer.concat([Buffer.from([agentMessage.REMOVE_IDENTITY]), wireString(blob)]),
      agentMessage.SUCCESS,
    );
  }

  /** Generates an Ed25519 key in the vault; resolves with its public key line. */
  generate() {
    return this.#extensionText("generate@agentpier.dev");
  }

  /** Imports an unencrypted private key; resolves with its public key line. */
  importKey(text) {
    return this.#extensionText("import@agentpier.dev", text);
  }

  /** The protocol version only; a reply of any protocol answers it. */
  async version() {
    const reader = await this.#expect(
      this.#extension("version@agentpier.dev"),
      agentMessage.EXTENSION_RESPONSE,
      { unkeyed: true },
    );
    const version = reader.u32();
    if (version === undefined) throw refused();
    return version;
  }

  /**
   * The protocol version, the relay socket and its host key line (null without a
   * relay), the number of password records (null from a protocol-1 vault), the
   * forwarder socket (null when not served) and the number of token records (both null
   * from a vault of protocol 2 or older), the mail socket (null when not served) and
   * the number of mail records (both null from a vault of protocol 8 or older), and
   * whether the vault knows the digest of the installation's access key (null from a
   * vault of protocol 9 or older).
   */
  async versionInfo() {
    const reader = await this.#expect(
      this.#extension("version@agentpier.dev"),
      agentMessage.EXTENSION_RESPONSE,
      { unkeyed: true },
    );
    const version = reader.u32();
    if (version === undefined) throw refused();
    const info = {
      version,
      relaySocket: null,
      relayHostKey: null,
      passwords: null,
      forwarderSocket: null,
      tokens: null,
      mailSocket: null,
      mailPasswords: null,
      digestKnown: null,
    };
    if (reader.done) return info;
    const relaySocket = reader.text();
    const relayHostKey = reader.text();
    const passwords = reader.u32();
    if (
      relaySocket === undefined ||
      relayHostKey === undefined ||
      passwords === undefined
    )
      throw refused();
    Object.assign(info, {
      relaySocket: relaySocket || null,
      relayHostKey: relayHostKey || null,
      passwords,
    });
    if (reader.done) return info;
    const forwarderSocket = reader.text();
    const tokens = reader.u32();
    if (forwarderSocket === undefined || tokens === undefined) throw refused();
    Object.assign(info, { forwarderSocket: forwarderSocket || null, tokens });
    if (reader.done) return info;
    const mailSocket = reader.text();
    const mailPasswords = reader.u32();
    if (mailSocket === undefined || mailPasswords === undefined) throw refused();
    Object.assign(info, { mailSocket: mailSocket || null, mailPasswords });
    if (reader.done) return info;
    const digestKnown = reader.u32();
    if (digestKnown === undefined) throw refused();
    return { ...info, digestKnown: digestKnown === 1 };
  }

  /** Stores a password bound to an access revision's host, port, user and host key. */
  async putPassword({ accessId, revision, host, port, username, hostKey }, password) {
    await this.#expect(
      this.#extension(
        "password-put@agentpier.dev",
        accessId,
        revision,
        host,
        u32(wirePort(port)),
        username,
        hostKey,
        password,
      ),
      agentMessage.SUCCESS,
    );
  }

  /** Removes one revision, all but `keepRevision`, or every record of an access. */
  async removePasswords(accessId, { revision, keepRevision } = {}) {
    await this.#expect(
      this.#extension(
        "password-remove@agentpier.dev",
        accessId,
        revision ?? "",
        keepRevision ?? "",
      ),
      agentMessage.SUCCESS,
    );
  }

  /** The revisions and bindings the vault holds for an access, sorted by revision. */
  async listPasswords(accessId) {
    const reader = await this.#expect(
      this.#extension("password-list@agentpier.dev", accessId),
      agentMessage.EXTENSION_RESPONSE,
    );
    const count = reader.u32();
    if (count === undefined || count > maxListed) throw refused();
    const entries = [];
    for (let index = 0; index < count; index += 1) {
      const revision = reader.text();
      const host = reader.text();
      const port = reader.u32();
      const username = reader.text();
      const hostKey = reader.text();
      if ([revision, host, port, username, hostKey].includes(undefined)) throw refused();
      entries.push({ revision, host, port, username, hostKey });
    }
    if (!reader.done) throw refused();
    return entries;
  }

  /** Stores a mail password bound to an account revision's servers and user names. */
  async putMail({ accountId, revision, imap, smtp, imapUser, smtpUser }, password) {
    await this.#expect(
      this.#extension(
        "mail-put@agentpier.dev",
        accountId,
        revision,
        imap?.host ?? "",
        u32(wirePort(imap?.port)),
        imap?.security ?? "",
        imapUser,
        smtp?.host ?? "",
        u32(wirePort(smtp?.port)),
        smtp?.security ?? "",
        smtpUser,
        password,
      ),
      agentMessage.SUCCESS,
    );
  }

  /** Removes one revision, all but `keepRevision`, or every record of a mail account. */
  async removeMail(accountId, { revision, keepRevision } = {}) {
    await this.#expect(
      this.#extension(
        "mail-remove@agentpier.dev",
        accountId,
        revision ?? "",
        keepRevision ?? "",
      ),
      agentMessage.SUCCESS,
    );
  }

  /** The revisions and bindings the vault holds for a mail account, sorted by revision. */
  async listMail(accountId) {
    const reader = await this.#expect(
      this.#extension("mail-list@agentpier.dev", accountId),
      agentMessage.EXTENSION_RESPONSE,
    );
    const count = reader.u32();
    if (count === undefined || count > maxListed) throw refused();
    const server = () => {
      const host = reader.text();
      const port = reader.u32();
      const security = reader.text();
      if ([host, port, security].includes(undefined)) throw refused();
      return { host, port, security };
    };
    const entries = [];
    for (let index = 0; index < count; index += 1) {
      const revision = reader.text();
      if (revision === undefined) throw refused();
      const imap = server();
      const imapUser = reader.text();
      const smtp = server();
      const smtpUser = reader.text();
      if (imapUser === undefined || smtpUser === undefined) throw refused();
      entries.push({ revision, imap, smtp, imapUser, smtpUser });
    }
    if (!reader.done) throw refused();
    return entries;
  }
}
