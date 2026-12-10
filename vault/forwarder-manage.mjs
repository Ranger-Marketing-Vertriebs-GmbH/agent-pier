// The token management of the vault's forwarder: list, put and remove of token records
// under /.vault/tokens, reached (from vault protocol 10 on) only through the keyed
// management path the forwarder admitted (forwarder-access.mjs). Audit lines name the
// ref, the host and the outcome, never a secret.
import {
  VAULT_TOKEN_PATH,
  tokenOrigin,
  validRef,
} from "../server/features/ssh/vault-token-wire.js";

const managedPrefix = `${VAULT_TOKEN_PATH}/`;

/**
 * `manage(req, res, path)` of a forwarder: `path` is the request's management path with
 * the access key taken off. `answer`, `refuse` and `audit` are the forwarder's.
 */
export function createManager({
  tokens,
  limits,
  log,
  instanceId,
  audit,
  answer,
  refuse,
}) {
  function manage(req, res, url) {
    const { method } = req;
    if (method === "GET" && url === VAULT_TOKEN_PATH) {
      return answer(req, res, 200, { tokens: tokens.list() });
    }
    const ref = url.startsWith(managedPrefix) ? url.slice(managedPrefix.length) : "";
    if (!ref || ref.includes("/") || (method !== "PUT" && method !== "DELETE")) {
      return refuse(req, res, "bad-request");
    }
    if (method === "DELETE") return remove(req, res, ref);
    readJson(req, res, ref);
  }

  function remove(req, res, ref) {
    if (!validRef(ref)) return answer(req, res, 400, { error: "invalid" });
    let record = null;
    try {
      record = tokens.get(ref);
    } catch {
      // Removed all the same; the audit line names no host.
    }
    if (tokens.remove(ref)) {
      audit({
        action: "token-remove",
        ref,
        ...(record ? { host: new URL(record.origin).hostname } : {}),
      });
    }
    answer(req, res, 204);
  }

  function auditPut(ref, origin, outcome) {
    const valid = tokenOrigin(origin);
    audit({
      action: "token-put",
      ...(validRef(ref) ? { ref } : {}),
      ...(valid ? { host: new URL(valid).hostname } : {}),
      outcome,
    });
  }

  function readJson(req, res, ref) {
    const declared = req.headers["content-length"];
    if (declared !== undefined && Number(declared) > limits.maxManagementBytes) {
      auditPut(ref, undefined, "refused");
      return answer(req, res, 413, { error: "invalid" });
    }
    // The whole body is bounded like the request head.
    const timer = setTimeout(() => req.socket.destroy(), limits.clientHeadersMs);
    req.once("end", () => clearTimeout(timer));
    req.socket.once("close", () => clearTimeout(timer));
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk) => {
      if (over) return;
      size += chunk.length;
      if (size <= limits.maxManagementBytes) return chunks.push(chunk);
      over = true;
      auditPut(ref, undefined, "refused");
      answer(req, res, 413, { error: "invalid" });
    });
    req.on("end", () => {
      if (over) return;
      try {
        store(req, res, ref, Buffer.concat(chunks).toString("utf8"));
      } catch (error) {
        log(`forwarder of instance ${instanceId}: failed (${error?.code ?? "error"})`);
        req.socket.destroy();
      }
    });
  }

  const putRefusals = {
    VAULT_TOKEN_INVALID: [400, "invalid"],
    VAULT_TOKEN_CONFLICT: [409, "conflict"],
    VAULT_TOKEN_LIMIT: [507, "limit"],
  };

  function store(req, res, ref, text) {
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Refused below.
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      auditPut(ref, undefined, "refused");
      return answer(req, res, 400, { error: "invalid" });
    }
    const { origin } = body;
    let result;
    try {
      result = tokens.put({ ...body, ref });
    } catch (error) {
      auditPut(ref, origin, "refused");
      const refusal = putRefusals[error?.code];
      if (refusal) return answer(req, res, refusal[0], { error: refusal[1] });
      log(`forwarder of instance ${instanceId}: put failed (${error?.code ?? "error"})`);
      return answer(req, res, 500, { error: "failed" });
    }
    if (result === "same") return answer(req, res, 200, { result: "same" });
    auditPut(ref, origin, "stored");
    answer(req, res, 201, { result: "stored" });
  }

  return manage;
}
