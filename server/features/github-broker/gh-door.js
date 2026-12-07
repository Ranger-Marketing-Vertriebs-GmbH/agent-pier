// The gh door of the GitHub broker: one Unix socket per session or agent, named in gh's
// `http_unix_socket`. gh then sends every request as plain HTTP/1.1 over the socket,
// the real host in the Host header. The socket names its holder; gh's hosts.yml holds
// the holder's access token, so gh sends `Authorization: token <access token>`.
//
// - A granted host whose connection is in the vault needs the holder's access token
//   (else 401, nothing sent) and goes through the vault forwarder with the record of the
//   request's origin; GitHub's own 401 is passed on and marks nothing (gh shows it as
//   today). A granted host whose connection's token is a file goes direct with the
//   caller's own Authorization (hosts.yml then holds that token).
// - Any other host (signed download URLs and the like) goes direct over HTTPS on port
//   443, without the client's Authorization and Cookie. A sandboxed holder reaches only
//   its granted hosts and GITHUB_DOWNLOAD_HOSTS there.
// - The door never reaches an IP literal, localhost or a port other than 443.
import crypto from "node:crypto";
import net from "node:net";
import { githubOrigins } from "../repositories/github-token-vault.js";
import {
  directExchange,
  directLimits,
  forwardExchange,
  hasBody,
  plainAnswer,
} from "./vault-exchange.js";

/** The hosts GitHub serves downloads from; a sandboxed holder reaches these as well. */
export const GITHUB_DOWNLOAD_HOSTS = Object.freeze([
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "gist.githubusercontent.com",
]);

/**
 * Bounds of one gh socket: open connections, a request head complete within `headMs`,
 * `idleMs` without traffic closes a connection, a kept-alive connection waits
 * `keepAliveMs` for its next request (longer than the reuse of gh's Go HTTP client);
 * `direct` bounds the requests the server sends itself (directLimits). No bound on a
 * body's total time.
 */
export const ghDoorLimits = Object.freeze({
  maxConnections: 32,
  headMs: 10_000,
  idleMs: 300_000,
  keepAliveMs: 60_000,
  direct: directLimits,
});

const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
// A dotted DNS name whose last label starts with a letter: no IP literal in any form the
// resolver accepts (127.1, 0x7f.0.0.1, 2130706433), no single label.
const DNS_NAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

const holderKind = (holder) => String(holder).split(":")[0];
const digest = (value) => crypto.createHash("sha256").update(value).digest();

/** The host a Host header names, lowercase, or null for anything the door must not reach. */
export function ghTargetHost(value) {
  if (typeof value !== "string") return null;
  let host = value.trim().toLowerCase();
  if (host.endsWith(":443")) host = host.slice(0, -4);
  if (!DNS_NAME.test(host) || net.isIP(host)) return null;
  if (host === "localhost" || host.endsWith(".localhost")) return null;
  return host;
}

// The access token of `Authorization: token <t>` (or `Bearer <t>`), or null.
function accessTokenOf(header) {
  const match = /^(?:token|bearer)\s+(\S+)$/i.exec(String(header ?? "").trim());
  return match ? match[1] : null;
}

function sameToken(given, expected) {
  return (
    typeof given === "string" &&
    typeof expected === "string" &&
    crypto.timingSafeEqual(digest(given), digest(expected))
  );
}

// Whether `host` is a host of a connection the grants name (the grant's key is the
// connection's hostname).
function grantedHost(grants, host) {
  return Object.keys(grants?.hosts ?? {}).some((key) => {
    try {
      return githubOrigins(`https://${key}`).some((o) => new URL(o).hostname === host);
    } catch {
      return false;
    }
  });
}

/**
 * The request handler of one holder's socket. `accessToken()` answers the holder's
 * current access token (null once revoked); `limits` are ghDoorLimits.direct.
 */
export function createGhDoor({
  holder,
  accessToken,
  routes,
  forwarderSocket,
  directRequest,
  log,
  limits = ghDoorLimits.direct,
}) {
  const kind = holderKind(holder);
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
    // A body the answer leaves unread must not hold up the connection.
    const close = hasBody(req);
    const host = ghTargetHost(req.headers.host);
    if (!host) return plainAnswer(res, 403, "This host cannot be reached.", { close });
    if (!methods.has(req.method) || !String(req.url).startsWith("/"))
      return plainAnswer(res, 405, "Not allowed through the GitHub broker.", { close });
    const token = accessToken();
    const found = token ? routes.granted(token) : null;
    if (!found || found.holder !== holder)
      return plainAnswer(res, 403, "This socket is no longer granted.", { close });
    // gh passes GitHub's 401 on: a rejected mark does not apply here.
    const route = routes.route(token, host, { mark: false });
    // A connection whose token is a file: hosts.yml holds that token, gh sends it.
    if (route?.mode === "own")
      return directExchange({
        origin: route.origin,
        req,
        res,
        keepAuthorization: true,
        request: directRequest,
        limits,
      });
    if (route) {
      if (!sameToken(accessTokenOf(req.headers.authorization), token))
        return plainAnswer(res, 401, "The access token does not match.", { close });
      const { status, vaultError } = await forwardExchange({
        socket: forwarderSocket,
        ref: route.ref,
        req,
        res,
      });
      if (status === null)
        warn(`GitHub broker: the key vault did not answer a gh request for ${host}.`);
      else if (vaultError)
        warn(
          `GitHub broker: a gh request of a ${kind} for ${host} failed in the key vault (${vaultError}).`,
        );
      return;
    }
    // A granted connection that cannot serve this host (no record for its origin, or
    // unreadable) is refused, never sent on without its token.
    if (grantedHost(found.grants, host))
      return plainAnswer(res, 502, "This GitHub connection cannot be used.", { close });
    if (found.grants?.sandboxed && !GITHUB_DOWNLOAD_HOSTS.includes(host))
      return plainAnswer(res, 403, "This host is not granted.", { close });
    const { status } = await directExchange({
      origin: `https://${host}`,
      req,
      res,
      request: directRequest,
      limits,
    });
    if (status === null)
      warn(`GitHub broker: ${host} could not be reached for a gh request of a ${kind}.`);
  }

  return (req, res) => {
    handle(req, res).catch(() => plainAnswer(res, 502, "The GitHub broker failed."));
  };
}
