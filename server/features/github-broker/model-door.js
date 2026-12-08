// The model door of the GitHub broker: plain HTTP on the broker's loopback listener under
// `/model/<c|a>-<id>/<slot>/…`. Sessions and agents get a door URL and a `model:` holder's
// access token instead of a provider key; the door checks the token and its grant and
// sends the request through the key vault's forwarder, which adds the key.
//
// - The raw request target is checked before anything is normalised: the prefix, then
//   the rest of the path must lie in one of the slot's base paths (per segment) and name
//   no `.` segment or one that starts with `..` (also percent-encoded), no `;`, `%3b`,
//   `%2f`, `%5c`, `//`, `\` or `#`.
// - The token arrives as `Authorization: Bearer <t>` or `x-api-key: <t>`; neither header
//   travels on. Browsers (`Origin`, `Sec-Fetch-Site`) are refused.
// - Every refusal is one JSON error body the OpenAI and Anthropic SDKs both read, and one
//   log line without token, key, path, query, header or body. A provider's own answer
//   passes on unchanged; a failure after its head cuts the connection.
import { parseCredentialName } from "../providers/model-key-slots.js";
import { accessTokenOf, forwardedMethods, holderKind } from "./door-rules.js";
import { dotSegment } from "./mcp-door.js";
import { forwardExchange, hasBody, relayResponse } from "./vault-exchange.js";

/**
 * Concurrent model requests per holder (429 beyond) and for the door (503 beyond), and
 * the idle bound of a `/model/` request's socket: the vault's 600 s head deadline plus a
 * margin, so the vault's bounds end a late head or a silent stream, not the listener's.
 */
export const modelDoorLimits = Object.freeze({
  maxPerHolder: 64,
  maxRequests: 256,
  socketTimeoutMs: 660_000,
});

const PREFIX =
  /^\/model\/((?:c|a)-[A-Za-z0-9_-]{1,64})\/(main|anthropic|openai)(?=\/|\?|$)/;

/** `{ name, slot, rest }` of a raw `/model/` request target, or null. */
export function parseModelTarget(url) {
  const match = typeof url === "string" ? PREFIX.exec(url) : null;
  if (!match) return null;
  return { name: match[1], slot: match[2], rest: url.slice(match[0].length) };
}

// Whether the raw rest of a target is free of anything a server could read as another
// path: fragments, backslashes, empty or dot segments, encoded slashes, and segments
// that start with `..` or carry a `;` (path parameters, as in `..;/`), also encoded. No
// provider API the door serves uses path parameters.
function plainRest(rest) {
  if (rest.includes("#") || rest.includes("\\")) return false;
  const query = rest.indexOf("?");
  const pathPart = query === -1 ? rest : rest.slice(0, query);
  if (pathPart.includes("//") || /%2f|%5c|;|%3b/i.test(pathPart)) return false;
  if (/(^|\/)(\.|%2e){2}/i.test(pathPart)) return false;
  return !dotSegment(pathPart);
}

// Whether the rest's path is one of the base paths or below one, per segment.
function withinBase(rest, basePaths) {
  const query = rest.indexOf("?");
  const pathPart = query === -1 ? rest : rest.slice(0, query);
  return basePaths.some(
    (base) =>
      typeof base === "string" && (pathPart === base || pathPart.startsWith(`${base}/`)),
  );
}

/** The door's answer for a refusal: `{ status, body }` with the one JSON error body. */
export function modelDoorError(status, type, message) {
  return {
    status,
    body: JSON.stringify({ type: "error", error: { type, message } }),
  };
}

const BUSY = "AgentPier's model access is busy; retry shortly.";
const MISSING =
  "The key for this connection is no longer in the key vault. Enter it again in AgentPier.";
const NOT_REACHED = "The provider could not be reached through the key vault.";

const refusals = {
  browser: modelDoorError(
    403,
    "permission_error",
    "Browsers may not use AgentPier's model access.",
  ),
  route: modelDoorError(404, "not_found_error", "Unknown model route."),
  token: modelDoorError(
    401,
    "authentication_error",
    "AgentPier model access: invalid access token.",
  ),
  grant: modelDoorError(
    403,
    "permission_error",
    "This session may not use this connection.",
  ),
  "holder-busy": modelDoorError(
    429,
    "rate_limit_error",
    "Too many model requests at once from this session; retry in a few seconds.",
  ),
  "door-busy": modelDoorError(503, "overloaded_error", BUSY),
  missing: modelDoorError(502, "api_error", MISSING),
  "no-vault": modelDoorError(502, "api_error", "The key vault is not reachable."),
  failed: modelDoorError(502, "api_error", "The model door failed."),
};

const vaultFailures = {
  "unknown-token": refusals.missing,
  busy: refusals["door-busy"],
  timeout: modelDoorError(504, "api_error", "The provider did not answer in time."),
  "too-large": modelDoorError(
    413,
    "request_too_large",
    "The request is too large for the key vault.",
  ),
};
const otherVaultFailure = modelDoorError(502, "api_error", NOT_REACHED);

// Writes a refusal once nothing was sent yet; a body left unread closes the connection.
function writeRefusal(req, res, { status, body }) {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    ...(status === 429 ? { "retry-after": "2" } : {}),
    ...(hasBody(req) ? { connection: "close" } : {}),
  });
  res.end(body);
}

// A vault failure code for a log line: only the vault's own short codes are named.
const logCode = (code) => (/^[a-z][a-z-]{0,31}$/.test(code) ? code : "other");

/** The answer of a listener without a model door. */
export function modelDoorMissing(req, res) {
  req.on("error", () => {});
  res.on("error", () => {});
  writeRefusal(req, res, refusals.route);
}

/**
 * The request handler of the model door. `routes.resolve(token)` gives `{ holder,
 * grants }` (only `model:` holders pass; `grants.models` lists the credential names);
 * `routes.target(name, slot)` gives (or resolves with) `{ ref, basePaths }`, "missing",
 * "no-vault" or null.
 */
export function createModelDoor({
  routes,
  forwarderSocket,
  log,
  limits = modelDoorLimits,
}) {
  const { maxPerHolder, maxRequests, socketTimeoutMs } = {
    ...modelDoorLimits,
    ...limits,
  };
  // holder -> its requests in flight; `total` counts all of them.
  const inFlight = new Map();
  let total = 0;

  const warn = (line) => {
    try {
      log?.warn?.(line);
    } catch {
      // A log that fails never fails a request.
    }
  };

  // Counts a request of `holder` until its answer is closed; the refusal code when it
  // has no place. The holder's bound comes first: one holder never shows as door-full.
  function admit(holder, res) {
    const own = inFlight.get(holder) ?? 0;
    if (own >= maxPerHolder) return "holder-busy";
    if (total >= maxRequests) return "door-busy";
    inFlight.set(holder, own + 1);
    total += 1;
    res.once("close", () => {
      total -= 1;
      const left = (inFlight.get(holder) ?? 1) - 1;
      if (left > 0) inFlight.set(holder, left);
      else inFlight.delete(holder);
    });
    return null;
  }

  async function handle(req, res) {
    req.on("error", () => {});
    res.on("error", () => {});
    req.socket?.setTimeout(socketTimeoutMs);
    const facts = { holder: "-", credential: "-", host: "-" };
    const refuse = (code, answer = refusals[code]) => {
      warn(`Model door: ${facts.holder} ${facts.credential} ${facts.host} ${code}.`);
      writeRefusal(req, res, answer);
    };

    if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined)
      return refuse("browser");
    if (!forwardedMethods.has(req.method)) return refuse("method", refusals.route);
    // Checks of the raw target alone, before the token: they name no stored route.
    const parsed = parseModelTarget(req.url);
    if (!parsed || !plainRest(parsed.rest)) return refuse("route");
    facts.credential = parseCredentialName(parsed.name)?.type ?? "-";

    const bearer = accessTokenOf(req.headers.authorization);
    const apiKey = req.headers["x-api-key"];
    const token = bearer ?? (typeof apiKey === "string" ? apiKey.trim() : null);
    // Neither header travels on: each carries an access token or nothing of use.
    delete req.headers.authorization;
    delete req.headers["x-api-key"];
    const found = token ? routes.resolve(token) : null;
    if (!found || !String(found.holder).startsWith("model:")) return refuse("token");
    facts.holder = holderKind(String(found.holder).slice("model:".length));

    // Only a name the holder is granted is looked up: whether any other exists stays
    // unknown to it.
    const models = found.grants?.models;
    if (!Array.isArray(models) || !models.includes(parsed.name)) return refuse("grant");
    const target = await routes.target(parsed.name, parsed.slot);
    if (!target) return refuse("route");
    const unusable = target === "missing" || target === "no-vault";
    if (!unusable) {
      // A route that names its upstream origin puts the host in the log line.
      if (URL.canParse(target.origin)) facts.host = new URL(target.origin).hostname;
      if (!Array.isArray(target.basePaths) || !withinBase(parsed.rest, target.basePaths))
        return refuse("route");
    }
    const full = admit(found.holder, res);
    if (full) return refuse(full);
    if (unusable) return refuse(target);

    const path = parsed.rest.startsWith("/") ? parsed.rest : `/${parsed.rest}`;
    const { status, vaultError, response } = await forwardExchange({
      socket: forwarderSocket,
      ref: target.ref,
      req,
      res: null,
      path,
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
      warn("Model door: - - - failed.");
      writeRefusal(req, res, refusals.failed);
    });
  };
}
