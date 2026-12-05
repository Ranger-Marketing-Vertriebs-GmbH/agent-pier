// Client of the vault's token management on an instance's forwarder socket
// (vault/forwarder.mjs, `/.vault/tokens`): one connection per call, one request, one
// reply. Errors name what failed and carry neither the request nor the secret.
import http from "node:http";
import { codedError } from "./ssh-agent-shared.js";
import {
  tokenBinding,
  tokenLimits,
  validKind,
  validRef,
  VAULT_TOKEN_PATH,
} from "./vault-token-wire.js";

// 500 records of at most a few hundred bytes each.
const maxReply = 1024 * 1024;

const unreachable = () =>
  codedError("SSH_VAULT_UNREACHABLE", "The SSH key vault is not reachable");
const refused = (reason) =>
  Object.assign(codedError("SSH_VAULT_REFUSED", "The SSH key vault refused"), {
    reason,
  });
const refusals = { 400: "invalid", 409: "conflict", 507: "limit" };
const refusalOf = (status) => refused(refusals[status] ?? "unexpected");

function checkedRef(ref) {
  if (!validRef(ref)) throw new TypeError("Invalid token ref");
  return ref;
}

// The listed entry without anything else the reply carries, or null.
function listedEntry(value) {
  if (!value || typeof value !== "object") return null;
  const binding = tokenBinding(value);
  if (!binding || !validRef(value.ref) || !validKind(value.kind)) return null;
  return { ref: value.ref, kind: value.kind, ...binding };
}

export class VaultTokenClient {
  constructor({ socket, timeoutMs = 5000 }) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
  }

  // One request; resolves with { status, body } once the reply has ended.
  #call(method, target, body) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.destroy();
        if (error) reject(error);
        else resolve(value);
      };
      const headers = body
        ? { "Content-Type": "application/json", "Content-Length": body.length }
        : {};
      const req = http.request(
        { socketPath: this.socket, method, path: target, headers, agent: false },
        (res) => {
          const chunks = [];
          let size = 0;
          res.on("data", (chunk) => {
            size += chunk.length;
            if (size > maxReply) return finish(refused("unexpected"));
            chunks.push(chunk);
          });
          res.on("error", () => finish(unreachable()));
          res.on("close", () => {
            if (!res.complete) finish(unreachable());
          });
          res.on("end", () =>
            finish(null, { status: res.statusCode, body: Buffer.concat(chunks) }),
          );
        },
      );
      const timer = setTimeout(() => finish(unreachable()), this.timeoutMs);
      req.on("error", () => finish(unreachable()));
      req.end(body);
    });
  }

  /** Stores a record under `ref`: "stored", or "same" when the binding is there. */
  async put({ ref, kind, origin, placement, secret }) {
    const target = `${VAULT_TOKEN_PATH}/${checkedRef(ref)}`;
    const body = Buffer.from(JSON.stringify({ kind, origin, placement, secret }));
    const { status } = await this.#call("PUT", target, body);
    if (status === 201) return "stored";
    if (status === 200) return "same";
    throw refusalOf(status);
  }

  /** Removes the record of `ref`; a ref the vault lacks is fine. */
  async remove(ref) {
    const { status } = await this.#call(
      "DELETE",
      `${VAULT_TOKEN_PATH}/${checkedRef(ref)}`,
    );
    if (status !== 204) throw refusalOf(status);
  }

  /** The records the vault holds, without secrets. */
  async list() {
    const { status, body } = await this.#call("GET", VAULT_TOKEN_PATH);
    if (status !== 200) throw refusalOf(status);
    let tokens;
    try {
      ({ tokens } = JSON.parse(body.toString("utf8")));
    } catch {
      throw refused("unexpected");
    }
    if (!Array.isArray(tokens) || tokens.length > tokenLimits.maxTokens)
      throw refused("unexpected");
    const entries = tokens.map(listedEntry);
    if (entries.includes(null)) throw refused("unexpected");
    if (new Set(entries.map((entry) => entry.ref)).size !== entries.length)
      throw refused("unexpected");
    return entries;
  }
}
