// The renewal of OAuth logins (records of kind oauth) inside the vault: before a forward
// uses an access token that expires within renewBeforeMs, or when the caller asks for
// the generation it holds to be renewed, the vault sends the refresh token to the
// record's token endpoint itself and stores the answer before anyone uses it. One
// renewal per ref at a time, at most maxRenewals at once. The token endpoint's answer
// is bounded on the wire (size and time); no redirect is followed. Note and audit lines
// carry a code, the ref, the token endpoint's host and an outcome, never a token, and
// nothing here puts a token into an error.
import http from "node:http";
import https from "node:https";
import { upstreamTarget } from "./forwarder-records.mjs";
import {
  OAUTH_KIND,
  oauthTokens,
  sameOAuthBinding,
} from "../server/features/ssh/vault-token-wire.js";

export const renewLimits = Object.freeze({
  renewBeforeMs: 60_000,
  maxRenewals: 8,
  timeoutMs: 15_000,
  maxResponseBytes: 65_536,
  defaultLifetimeMs: 3_600_000,
});

/** OAuth errors (on status 400 or 401) after which only a new login helps. */
export const terminalErrors = new Set([
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
]);

// The longest lifetime taken from expires_in: one year.
const maxLifetimeMs = 31_536_000_000;

const validRenew = (value) => Number.isSafeInteger(value) && value >= 1;

// Whether `current` is still exactly the record a renewal started from: a record
// removed and put again meanwhile (another login under the same ref) is not.
function unchanged(current, snapshot) {
  return (
    current?.kind === OAUTH_KIND &&
    sameOAuthBinding(current, snapshot) &&
    ["generation", "state", "access", "refresh", "expiresAt"].every(
      (key) => current[key] === snapshot[key],
    )
  );
}

// The JSON object of a body, or null.
function jsonObject(body) {
  try {
    const value = JSON.parse(body.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function createRenewer({
  tokens,
  limits = renewLimits,
  note = () => {},
  audit = () => {},
  now = Date.now,
}) {
  // ref -> the promise of its running renewal.
  const running = new Map();

  /**
   * The record to forward with (`{ record }`), renewed first when due, or `{ code }`:
   * unknown-token, relogin, refresh-failed, busy or bad-request. A record that cannot
   * be read rejects, as a read of the token files does.
   */
  async function ready(ref, { renew = null } = {}) {
    const record = tokens.get(ref);
    if (!record || record.kind !== OAUTH_KIND) return { code: "unknown-token" };
    if (record.state === "relogin") return { code: "relogin" };
    if (renew !== null && (!validRenew(renew) || renew > record.generation))
      return { code: "bad-request" };
    const due =
      record.expiresAt - now() < limits.renewBeforeMs || renew === record.generation;
    if (!due) return { record };
    const pending = running.get(ref);
    if (pending) return pending;
    if (running.size >= limits.maxRenewals) return { code: "busy" };
    const renewal = renewOnce(ref, record).finally(() => running.delete(ref));
    running.set(ref, renewal);
    return renewal;
  }

  async function renewOnce(ref, snapshot) {
    const host = new URL(snapshot.tokenEndpoint).hostname;
    // `outcome` goes to the note and audit line, `code` to the forward.
    const done = (outcome, code = outcome) => {
      note(outcome, ref);
      audit({ action: "token-renew", ref, host, outcome });
      return { code };
    };
    const answer = await exchange(snapshot);
    const next = answer && nextState(answer, snapshot);
    if (!next) return done(removed(ref) ? "unknown-token" : "refresh-failed");
    let current;
    try {
      current = tokens.get(ref);
    } catch {
      return done("refresh-failed");
    }
    if (!current || current.kind !== OAUTH_KIND) return done("unknown-token");
    if (!unchanged(current, snapshot)) return done("refresh-failed");
    let written;
    try {
      written = tokens.rewrite(ref, next);
    } catch {
      // A renewed pair that could not be stored: the rotated refresh token is lost.
      return done(
        next.state === "ok" ? "renew-not-stored" : "refresh-failed",
        "refresh-failed",
      );
    }
    if (!written) return done("unknown-token");
    if (next.state === "relogin") return done("relogin");
    let record = null;
    try {
      record = tokens.get(ref);
    } catch {
      return done("refresh-failed");
    }
    if (!record) return done("unknown-token");
    done("renewed");
    return { record };
  }

  // Whether the ref no longer holds an oauth record (a record that cannot be read is
  // not taken as removed).
  function removed(ref) {
    try {
      const current = tokens.get(ref);
      return !current || current.kind !== OAUTH_KIND;
    } catch {
      return false;
    }
  }

  // The lifetime in ms an expires_in gives: a positive number, or a numeric string of
  // up to nine digits, at most one year; anything else is the default of one hour.
  function lifetimeMs(value) {
    const seconds =
      typeof value === "string" && /^[0-9]{1,9}$/.test(value) ? Number(value) : value;
    if (typeof seconds !== "number" || !(seconds > 0)) return limits.defaultLifetimeMs;
    return Math.min(Math.round(seconds * 1000), maxLifetimeMs);
  }

  // What to store after an answer of the token endpoint, or null when the answer is
  // unusable (the renewal failed for now and the record stays as it is).
  function nextState({ status, body }, snapshot) {
    const value = jsonObject(body);
    if (!value) return null;
    const { generation, access, refresh, expiresAt } = snapshot;
    if (status === 400 || status === 401) {
      if (typeof value.error !== "string" || !terminalErrors.has(value.error))
        return null;
      return { access, refresh, expiresAt, generation, state: "relogin" };
    }
    if (status !== 200) return null;
    const rotated = value.refresh_token;
    const next = oauthTokens({
      access: value.access_token,
      refresh:
        rotated === undefined || rotated === null || rotated === "" ? refresh : rotated,
      expiresAt: now() + lifetimeMs(value.expires_in),
    });
    return next ? { ...next, generation: generation + 1, state: "ok" } : null;
  }

  /**
   * The refresh request: `{ status, body }` for a 200, 400 or 401 whose body stayed
   * within maxResponseBytes, else null (network, TLS, a redirect or another status, a
   * body over the cap, or no end within timeoutMs). Bounded as it arrives.
   */
  function exchange(record) {
    return new Promise((resolve) => {
      let request = null;
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request?.destroy();
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), limits.timeoutMs);
      const url = new URL(record.tokenEndpoint);
      const form = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: record.refresh,
        client_id: record.clientId,
      });
      if (record.resource !== undefined) form.set("resource", record.resource);
      const body = Buffer.from(form.toString());
      const { secure, options } = upstreamTarget(url);
      try {
        request = (secure ? https : http).request({
          ...options,
          method: "POST",
          path: url.pathname + url.search,
          headers: [
            "Host",
            url.host,
            "Content-Type",
            "application/x-www-form-urlencoded",
            "Accept",
            "application/json",
            "Accept-Encoding",
            "identity",
            "Content-Length",
            String(body.length),
          ],
        });
      } catch {
        return finish(null);
      }
      request.on("error", () => finish(null));
      request.on("response", (response) => {
        response.on("error", () => finish(null));
        const status = response.statusCode;
        const declared = Number(response.headers["content-length"]);
        if (![200, 400, 401].includes(status) || declared > limits.maxResponseBytes)
          return finish(null);
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > limits.maxResponseBytes) return finish(null);
          chunks.push(chunk);
        });
        response.once("end", () => finish({ status, body: Buffer.concat(chunks) }));
        response.once("close", () => finish(null));
      });
      request.end(body);
    });
  }

  return { ready };
}
