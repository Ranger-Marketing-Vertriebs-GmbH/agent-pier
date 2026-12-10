import { pipeline } from "node:stream";
import { forwardHeaders, proxyError, readBody } from "../model-logins/runtime-proxy.js";
import { endpointRewriter } from "./sse-endpoint-rewriter.js";
import { RedirectRefused, bodyStreams, upstreamRequest } from "./upstream-request.js";
import { vaultUpstream } from "./vault-upstream.js";

// The MCP part of AgentPier's runtime proxy (model-logins/runtime-proxy.js):
// `/mcp/<serverId>` is a Streamable HTTP passthrough to an OAuth MCP server whose
// login AgentPier holds (mcp-oauth-agentpier.js). For a server on the legacy HTTP+SSE
// transport it passes the GET event stream, rewriting its `endpoint` event to
// `/mcp/<serverId>/message?target=<path>`, and forwards POSTs there to the announced
// URL on the server's own origin. POST, GET (the server's SSE
// stream) and DELETE (session end) pass with their bodies and the protocol headers
// (Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID, Accept); the proxy adds the
// server's current access token. On a 401 it renews the token once and replays the
// request; the upstream's WWW-Authenticate never reaches the runtime, so neither
// OpenClaw nor Hermes starts an OAuth flow of its own. OpenClaw and Hermes compile
// the server as a plain HTTP server with the proxy URL and its credential
// (mcp-inputs.js proxiedServers).
//
// Every request to the server goes through upstream-request.js: it connects to the
// addresses it resolved, and a redirect the server answers is followed there under the
// address rule of the OAuth flow (the server's origin, or an address no more internal
// than the server; at most 5 hops), with the access token and the MCP session id only
// on the server's own origin. A redirect that is not followed ends as 502
// `upstream_redirect_refused`; a `Location` never reaches the runtime, which would
// follow it on its own.
//
// Path (b): a header server whose values are in the key vault (mcp-header-vault.js)
// passes the same way, for agents and for the coding CLIs (`cli:<id>`), but each
// request goes through the vault's forwarder with the server's records
// (vault-upstream.js, throughVault): the proxy never holds a value, redirects stay on
// the records' origin, and the vault's failures answer as vaultAnswers lists.
//
// Path (c): an OAuth server whose login is in the key vault (mcp-login-vault.js) passes
// through the forwarder in the same way, for agents only; the vault places and renews
// the access token. A 401 of the server that names the generation it was answered with
// is sent once more with that generation to renew (the buffered body again); the
// second answer passes. A file login that its own renewal moved into the vault
// (IN_VAULT) is served this way within the same request.

const responseDropped = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "set-cookie",
  "www-authenticate",
  "location",
  "agentpier-vault-generation",
]);

/**
 * `servers.definition(id)`: the stored definition (unredacted URL) or null;
 * `oauth`: AgentPierMcpOAuth (`held`, `token`); `headers`: McpHeaderVault (`vaulted`,
 * `target`) or null; `logins`: McpLoginVault (`vaulted`, `target`, `noteRelogin`) or
 * null; `authorize(serverId, consumer)`: whether the credential's agent,
 * the OpenClaw Gateway or coding CLI (`cli:<id>`) may still use the server.
 * `warn` reports a redirect that was not followed, once per server and target, and a
 * refusal of paths (b) and (c), once per server and code;
 * `lookup` and `send` replace the DNS lookup and the pinned request in tests.
 */
export function mcpRoute({
  servers,
  oauth,
  headers = null,
  logins = null,
  authorize = () => false,
  warn = () => {},
  lookup,
  send: sendImpl,
}) {
  const warned = new Set();
  return async (req, res, { scope, rest, search }) => {
    const [, serverId, consumer] = scope;
    // `/mcp/<id>`, and for an SSE server its message endpoint `/mcp/<id>/message`.
    const message = rest === `${serverId}/message`;
    if (
      (rest !== serverId && !message) ||
      !["GET", "POST", "DELETE"].includes(req.method)
    )
      return proxyError(res, 404, "not_found", "Unknown MCP route.");
    const server = servers.definition(serverId);
    // An OAuth server whose login AgentPier holds, or a header server whose values
    // are in the key vault.
    const vaulted = server?.auth === "headers" && !!headers?.vaulted(serverId);
    if (!server || (!vaulted && (server.auth !== "oauth" || !oauth.held(serverId))))
      return proxyError(res, 404, "not_found", "Unknown MCP server.");
    const sse = server.transport === "sse";
    // The message endpoint the SSE server announced, on the server's own origin.
    const target = message
      ? messageTarget(server, search)
      : `${server.url}${search || ""}`;
    if (!target || (message && (!sse || req.method !== "POST")))
      return proxyError(res, 404, "not_found", "Unknown MCP route.");
    // Only the agents bound to this server (proxy-access.js), checked per request; a
    // coding CLI (`cli:<id>`) only a vaulted header server, never an OAuth login.
    if (
      !consumer ||
      (!vaulted && consumer.startsWith("cli:")) ||
      !(await authorize(serverId, consumer))
    )
      return proxyError(res, 403, "forbidden", "This agent may not use this MCP server.");
    // A login in the key vault (path c), admitted like any held login.
    const inVault = !vaulted && server.auth === "oauth" && !!logins?.vaulted(serverId);
    // A refusal of paths (b) and (c), logged once per server and code: no value, URL
    // or name.
    const refuse = (failure) => {
      const [status, code, text, extra] = vaultAnswers[failure];
      if (!warned.has(`${serverId} ${code}`) && warned.size < 200) {
        warned.add(`${serverId} ${code}`);
        warn(`AgentPier's MCP proxy refused a request for server ${serverId} (${code}).`);
      }
      return proxyError(res, status, code, text, extra);
    };
    let body;
    try {
      body = req.method === "POST" ? await readBody(req) : undefined;
    } catch (error) {
      if ((vaulted || inVault) && error.status === 413) return refuse("too-large");
      return proxyError(
        res,
        error.status || 400,
        "invalid_request",
        "Unreadable request.",
      );
    }
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    // Paths (b) and (c); undefined after a refusal was answered.
    const viaVault = async (login) => {
      try {
        return login
          ? await throughLogin(logins, server, target, req, body, abort.signal)
          : await throughVault(headers, serverId, target, req, body, abort.signal);
      } catch (error) {
        if (abort.signal.aborted) return void res.destroy();
        const failure = login ? loginFailure(error) : vaultFailure(error);
        if (login && error?.vaultCode === "relogin") logins.noteRelogin(serverId);
        return void refuse(failure);
      }
    };
    let result;
    if (vaulted || inVault) {
      result = await viaVault(inVault);
      if (!result) return;
    }
    // Path (a): an OAuth server with the access token AgentPier holds.
    const upstream = result
      ? null
      : upstreamRequest(server.url, { lookup, ...(sendImpl && { send: sendImpl }) });
    const send = async (stale) => {
      const token = await oauth.token(server, { stale });
      const result = await upstream(target, {
        method: req.method,
        headers: forwardHeaders(req.headers, [
          "cookie",
          "accept-encoding",
          "authorization",
        ]),
        credentials: { authorization: `Bearer ${token}` },
        body,
        signal: abort.signal,
      });
      return { ...result, token };
    };
    // Path (a)'s answer to a failure.
    const fileFailure = (error) => {
      if (error instanceof RedirectRefused) {
        const key = `${serverId} ${error.reason} ${error.target}`;
        if (!warned.has(key) && warned.size < 200) {
          warned.add(key);
          warn(
            `AgentPier did not follow a redirect of the MCP server "${server.name}" (${error.reason}${error.target ? `, to ${error.target}` : ""}).`,
          );
        }
        return proxyError(
          res,
          502,
          "upstream_redirect_refused",
          "The MCP server redirected to a URL AgentPier does not follow.",
        );
      }
      if (error?.code === "LOGIN_REQUIRED")
        return proxyError(
          res,
          401,
          "agentpier_login_required",
          "Sign in to this MCP server in AgentPier.",
        );
      if (error?.code === "REFRESH_FAILED")
        return proxyError(res, 503, "agentpier_refresh_failed", "Login renewal failed.", {
          "retry-after": "30",
        });
      return proxyError(res, 502, "upstream_unreachable", "MCP server unreachable.");
    };
    try {
      result ??= await send();
      // Only the server itself can say that its token is stale.
      if (upstream && result.response.statusCode === 401 && result.own) {
        result.response.on("error", () => {}).destroy();
        result = await send(result.token);
      }
    } catch (error) {
      if (abort.signal.aborted) return res.destroy();
      if (error?.code !== "IN_VAULT" || !logins) return fileFailure(error);
      // Its renewal moved the login into the key vault: this request goes there too.
      result = await viaVault(true);
      if (!result) return;
    }
    const { response } = result;
    const answer = {};
    for (const [name, value] of Object.entries(response.headers))
      if (!responseDropped.has(name)) answer[name] = value;
    res.writeHead(response.statusCode, answer);
    res.flushHeaders();
    // An SSE server's event stream names its message endpoint: the runtime posts there
    // through the proxy, never to the server itself (sse-endpoint-rewriter.js).
    const events =
      sse && !message && /text\/event-stream/.test(answer["content-type"] || "");
    // An error on any part (the server's body, its decoding, the rewriter, the
    // runtime's connection) destroys every part, and so ends this response and the
    // request to the server; `pipe` would leave the others open and the error unheard.
    pipeline(
      [
        ...bodyStreams(response),
        ...(events ? [endpointRewriter(server, serverId)] : []),
        res,
      ],
      (error) => error && abort.abort(),
    );
  };
}

// The answers of paths (b) and (c) to a failure (vaultFailure, loginFailure): status,
// code, message, headers.
const vaultAnswers = {
  missing: [
    502,
    "agentpier_header_missing",
    "A header of this MCP server is no longer in the key vault. Enter the header again in AgentPier.",
  ],
  login: [401, "agentpier_login_required", "Sign in to this MCP server in AgentPier."],
  "refresh-failed": [
    503,
    "agentpier_refresh_failed",
    "Login renewal failed.",
    { "retry-after": "30" },
  ],
  unreachable: [502, "agentpier_vault_unreachable", "The key vault is not reachable."],
  "access-denied": [
    503,
    "agentpier_vault_access_denied",
    "The key vault refuses the access key of this installation. Run the setup command of the key vault again.",
  ],
  busy: [
    503,
    "agentpier_vault_busy",
    "The key vault is busy; retry shortly.",
    { "retry-after": "2" },
  ],
  "too-large": [413, "request_too_large", "The request is too large for the key vault."],
  timeout: [504, "upstream_timeout", "The MCP server did not answer in time."],
  redirect: [
    502,
    "upstream_redirect_refused",
    "The MCP server redirected to a URL AgentPier does not follow.",
  ],
  other: [502, "upstream_unreachable", "MCP server unreachable."],
};

/** The `vaultAnswers` key of an error of throughVault. */
function vaultFailure(error) {
  if (error instanceof RedirectRefused) return "redirect";
  if (error?.code === "VAULT_UNREACHABLE") return "unreachable";
  if (error?.code !== "VAULT_FORWARD") return "other";
  if (error.vaultCode === "unknown-token") return "missing";
  return ["busy", "too-large", "timeout", "access-denied"].includes(error.vaultCode)
    ? error.vaultCode
    : "other";
}

/** The `vaultAnswers` key of an error of throughLogin. */
function loginFailure(error) {
  const code = error?.code === "VAULT_FORWARD" ? error.vaultCode : null;
  if (code === "relogin" || code === "unknown-token") return "login";
  if (code === "refresh-failed") return code;
  return vaultFailure(error);
}

/**
 * Path (c): one request of an OAuth server whose login is in the key vault, through the
 * vault's forwarder with the login's record. The client's Authorization, Cookie and
 * Accept-Encoding stay behind; the vault sets the access token. A 401 that names the
 * generation it was answered with goes once more, asking the vault to renew that
 * generation. Throws for loginFailure.
 */
async function throughLogin(logins, server, target, req, body, signal) {
  const found = await logins.target(server);
  if (found === "missing")
    throw Object.assign(Error("missing"), {
      code: "VAULT_FORWARD",
      vaultCode: "unknown-token",
    });
  // "no-vault", "update-needed", or no login vault at all.
  if (!found || typeof found !== "object")
    throw Object.assign(Error("no vault"), { code: "VAULT_UNREACHABLE" });
  const upstream = vaultUpstream(found);
  const send = (renew) =>
    upstream(target, {
      method: req.method,
      headers: forwardHeaders(req.headers, [
        "cookie",
        "accept-encoding",
        "authorization",
      ]),
      body,
      signal,
      renew,
    });
  const result = await send();
  const { statusCode, headers } = result.response;
  const generation = Number(headers["agentpier-vault-generation"]);
  if (statusCode !== 401 || !Number.isSafeInteger(generation) || generation < 1)
    return result;
  result.response.on("error", () => {}).destroy();
  return send(generation);
}

/**
 * Path (b): one request of a header server whose values are in the key vault, through
 * the vault's forwarder with the server's records (vault-upstream.js). The client's
 * Authorization (the proxy credential), Cookie and any header of a record's name stay
 * behind; the vault sets the records' values. No 401 replay: there is no login to
 * renew. Throws for vaultFailure.
 */
async function throughVault(headers, serverId, target, req, body, signal) {
  const found = await headers.target(serverId);
  if (found === "missing")
    throw Object.assign(Error("missing"), {
      code: "VAULT_FORWARD",
      vaultCode: "unknown-token",
    });
  if (!found || typeof found !== "object")
    throw Object.assign(Error("no vault"), { code: "VAULT_UNREACHABLE" });
  const names = (found.names || []).map((name) => name.toLowerCase());
  return vaultUpstream(found)(target, {
    method: req.method,
    headers: forwardHeaders(req.headers, [
      "cookie",
      "accept-encoding",
      "authorization",
      ...names,
    ]),
    body,
    signal,
  });
}

/** The upstream URL of `/mcp/<id>/message?target=…`, or null off the server's origin. */
function messageTarget(server, search) {
  try {
    const encoded = new URLSearchParams(search || "").get("target");
    const url = new URL(
      Buffer.from(encoded || "", "base64url").toString("utf8"),
      server.url,
    );
    return url.origin === new URL(server.url).origin ? url.href : null;
  } catch {
    return null;
  }
}
