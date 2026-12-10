// The service door of the GitHub broker: plain HTTP on the broker's loopback listener
// under `/svc/<telegram|deepgram|brave>/…`. Agents get a door URL and a `model:`
// holder's access token instead of a service key; the door checks the token and the
// holder's `services` grant and sends the request through the key vault's forwarder,
// which adds the key.
//
// - Telegram's token is the path segment `bot<botId>:<token>` (the first segment, or the
//   second after `file`); it travels on as `botAGENTPIER_VAULT_TOKEN`. Deepgram's arrives
//   as `Authorization: Token|Bearer <t>`, Brave's as `X-Subscription-Token`.
//   `Authorization`, `x-api-key`, `x-subscription-token` and `Referer` never travel on,
//   and a target that repeats the access token elsewhere has no route.
// - The checks run in a fixed order, each refusal answered at once: browser 403, method
//   404, raw target 404 (prefix, raw-path rules, the placeholder anywhere, Telegram's bot
//   segment), token 401, grant 403, route 404, holder cap 429, door cap 503, record 502.
// - Every refusal is one JSON body Telegram clients and the others read, and one log line
//   with holder kind, service and code: never a token, bot id, path, query, header or
//   body. A service's own answer passes on unchanged.
// - No socket timeout of its own: the listener's idle bound stays, and the vault's head
//   bound ends a long poll first. Its places are its own: long polls take no model place.
import { ssh as sshText } from "../../lib/i18n/en/ssh.js";
import { VAULT_TOKEN_PLACEHOLDER } from "../ssh/vault-token-wire.js";
import {
  accessTokenOf,
  createAdmission,
  holderKind,
  logCode,
  plainRest,
  writeRefusal,
} from "./door-rules.js";
import { forwardExchange, relayResponse } from "./vault-exchange.js";

/** Concurrent service requests per holder (429 beyond) and for the door (503 beyond). */
export const serviceDoorLimits = Object.freeze({ maxPerHolder: 96, maxRequests: 192 });

/** The door's answer for a refusal: `{ status, body }` with the one JSON refusal body. */
export function serviceDoorError(status, type, message) {
  return {
    status,
    body: JSON.stringify({
      ok: false,
      error_code: status,
      description: message,
      type: "error",
      error: { type, message },
      ...(status === 429 ? { parameters: { retry_after: 2 } } : {}),
    }),
  };
}

const BUSY = "AgentPier's service access is busy; retry shortly.";
const MISSING =
  "The key for this service is no longer in the key vault. Enter it again in AgentPier.";

const refusals = {
  browser: serviceDoorError(
    403,
    "permission_error",
    "Browsers may not use AgentPier's service access.",
  ),
  route: serviceDoorError(404, "not_found_error", "Unknown service route."),
  token: serviceDoorError(
    401,
    "authentication_error",
    "AgentPier service access: invalid access token.",
  ),
  grant: serviceDoorError(
    403,
    "permission_error",
    "This agent may not use this service key.",
  ),
  "holder-busy": serviceDoorError(
    429,
    "rate_limit_error",
    "Too many service requests at once from this agent; retry in a few seconds.",
  ),
  "door-busy": serviceDoorError(503, "overloaded_error", BUSY),
  missing: serviceDoorError(502, "api_error", MISSING),
  "no-vault": serviceDoorError(502, "api_error", "The key vault is not reachable."),
  failed: serviceDoorError(502, "api_error", "The service door failed."),
};

const vaultFailures = {
  "unknown-token": refusals.missing,
  busy: refusals["door-busy"],
  "access-denied": serviceDoorError(503, "api_error", sshText.vaultAccessDenied),
  timeout: serviceDoorError(504, "api_error", "The service did not answer in time."),
  "too-large": serviceDoorError(
    413,
    "request_too_large",
    "The request is too large for the key vault.",
  ),
};
const otherVaultFailure = serviceDoorError(
  502,
  "api_error",
  "The service could not be reached through the key vault.",
);

const PREFIX = /^\/svc\/(telegram|deepgram|brave)(?=\/|\?|$)/;
const BOT_SEGMENT = /^bot(\d{1,20})(?::|%3[Aa])([A-Za-z0-9_-]{20,128})$/;
const BOT_METHOD = /^[A-Za-z]{1,64}$/;
// A tricked agent could redirect the bot's updates or lock the bot out with these.
const REFUSED_BOT_METHODS = new Set(["setwebhook", "logout", "close"]);

// The path of a raw rest without its query, and the query with its `?`.
function splitRest(rest) {
  const at = rest.indexOf("?");
  return at === -1
    ? { pathPart: rest, query: "" }
    : { pathPart: rest.slice(0, at), query: rest.slice(at) };
}

// Whether `text` repeats an access token, as it is or percent-decoded. Each `%XX` is
// decoded on its own and a malformed escape stays as it is, so none switches the check
// off (an access token is ASCII).
function repeats(text, token) {
  const decoded = text.replace(/%([0-9A-Fa-f]{2})/g, (_escape, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  return text.includes(token) || decoded.includes(token);
}

// A header's value as a token, or null.
const headerToken = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * The services. `read(rest)` gives `{ pathPart, credential, path, pathToken? }` of a raw
 * rest, or null when it names no well-formed target (step 3); `token(headers, target)`
 * the access token (step 4); `passes(method, target)` whether the row passes the
 * request (step 6).
 */
const services = {
  telegram: {
    read(rest) {
      const { pathPart, query } = splitRest(rest);
      if (!pathPart.startsWith("/")) return null;
      const segments = pathPart.slice(1).split("/");
      const at = segments[0] === "file" ? 1 : 0;
      const match = BOT_SEGMENT.exec(segments[at] ?? "");
      if (!match) return null;
      const sent = segments.with(at, `bot${VAULT_TOKEN_PLACEHOLDER}`);
      const path = `/${sent.join("/")}${query}`;
      // The access token travels on nowhere else in the target.
      if (repeats(path, match[2])) return null;
      return { segments, credential: `t-${match[1]}`, pathToken: match[2], path };
    },
    token: (_headers, target) => target.pathToken,
    passes(method, { segments }) {
      if (segments[0] === "file")
        return (
          method === "GET" && segments.length > 2 && segments.slice(2).every(Boolean)
        );
      return (
        segments.length === 2 &&
        BOT_METHOD.test(segments[1]) &&
        !REFUSED_BOT_METHODS.has(segments[1].toLowerCase())
      );
    },
  },
  deepgram: {
    read: (rest) => ({ ...splitRest(rest), credential: "deepgram", path: rest }),
    token: (headers) => accessTokenOf(headers.authorization),
    passes: (method, { pathPart }) => method === "POST" && pathPart === "/v1/listen",
  },
  brave: {
    read: (rest) => ({ ...splitRest(rest), credential: "brave", path: rest }),
    token: (headers) => headerToken(headers["x-subscription-token"]),
    passes: (method, { pathPart }) =>
      method === "GET" &&
      (pathPart === "/res/v1/web/search" || pathPart === "/res/v1/llm/context"),
  },
};

/** The answer of a listener without a service door. */
export function serviceDoorMissing(req, res) {
  req.on("error", () => {});
  res.on("error", () => {});
  writeRefusal(req, res, refusals.route);
}

/**
 * The request handler of the service door. `routes.resolve(token)` gives `{ holder,
 * grants }` (only `model:` holders pass; `grants.services` lists the credential names);
 * `routes.target(name)` gives (or resolves with) `{ ref, origin }`, "missing",
 * "no-vault" or null.
 */
export function createServiceDoor({
  routes,
  forwarderSocket,
  log,
  limits = serviceDoorLimits,
}) {
  const { admit } = createAdmission({ ...serviceDoorLimits, ...limits });

  const warn = (line) => {
    try {
      log?.warn?.(line);
    } catch {
      // A log that fails never fails a request.
    }
  };

  async function handle(req, res) {
    req.on("error", () => {});
    res.on("error", () => {});
    const facts = { holder: "-", service: "-" };
    const refuse = (code, answer = refusals[code]) => {
      warn(`Service door: ${facts.holder} ${facts.service} ${code}.`);
      writeRefusal(req, res, answer);
    };

    // 1. A browser.
    if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined)
      return refuse("browser");
    // 2. The method.
    if (req.method !== "GET" && req.method !== "POST")
      return refuse("method", refusals.route);
    // 3. The raw target alone, before the token: it names no stored route.
    const url = typeof req.url === "string" ? req.url : "";
    const prefix = PREFIX.exec(url);
    if (!prefix) return refuse("route");
    facts.service = prefix[1];
    const service = services[prefix[1]];
    const rest = url.slice(prefix[0].length);
    if (!plainRest(rest) || url.includes(VAULT_TOKEN_PLACEHOLDER)) return refuse("route");
    const target = service.read(rest);
    if (!target) return refuse("route");

    // 4. The token. None of these headers travels on: each carries an access token or
    // nothing of use (a Referer may repeat a target that held one).
    const token = service.token(req.headers, target);
    delete req.headers.authorization;
    delete req.headers["x-api-key"];
    delete req.headers["x-subscription-token"];
    delete req.headers.referer;
    const found = token ? routes.resolve(token) : null;
    if (!found || !String(found.holder).startsWith("model:")) return refuse("token");
    facts.holder = holderKind(String(found.holder).slice("model:".length));
    // A header's token repeated in the target would travel on: no route.
    if (repeats(target.path, token)) return refuse("route");

    // 5. The grant: only a name the holder is granted is looked up, so whether any other
    // exists stays unknown to it.
    const granted = found.grants?.services;
    if (!Array.isArray(granted) || !granted.includes(target.credential))
      return refuse("grant");
    // 6. The route.
    if (!service.passes(req.method, target)) return refuse("route");
    const record = await routes.target(target.credential);
    if (!record) return refuse("route");
    // 7, 8. The places.
    const full = admit(found.holder, res);
    // A client that went away while the route was looked up: nothing to answer or log.
    if (full === "gone") return;
    if (full) return refuse(full);
    // 9. The record.
    if (record === "missing" || record === "no-vault") return refuse(record);

    // 10. Through the forwarder.
    const { status, vaultError, response } = await forwardExchange({
      socket: forwarderSocket,
      ref: record.ref,
      req,
      res: null,
      path: target.path,
    });
    // A client that went away ended the exchange itself: nothing to answer or log.
    if (status === null) return res.destroyed ? undefined : refuse("no-vault");
    if (vaultError) {
      response.resume();
      const answer = Object.hasOwn(vaultFailures, vaultError)
        ? vaultFailures[vaultError]
        : otherVaultFailure;
      return refuse(logCode(vaultError), answer);
    }
    await relayResponse(response, res);
  }

  return (req, res) => {
    handle(req, res).catch(() => {
      warn("Service door: - - failed.");
      writeRefusal(req, res, refusals.failed);
    });
  };
}
