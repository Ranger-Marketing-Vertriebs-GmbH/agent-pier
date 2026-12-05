import express from "express";
import {
  idleDuration,
  localAttempts,
  networkAttempts,
  ownerTailnetAttempts,
  tailnetAttempts,
} from "../features/login/login-store.js";
import { loginErrors, loginProblem } from "../features/login/login-errors.js";
import { operatorCommand } from "../lib/operator-commands.js";
import { loginMessages as copy } from "../lib/i18n/de/login.js";
import { principalOf } from "../features/users/identity.js";
import { loginAudit } from "./login-audit.js";
import {
  cookieValues,
  hostSessionCookie,
  sessionCookie,
  sessionCookieNames,
} from "../features/login/session-cookie.js";
/** Every value of one session cookie name in the request, in header order. */
export function sessionTokens(req, name = sessionCookie) {
  return cookieValues(req.headers.cookie, name);
}
// authorizeRequest and the preview gate mark requests that arrived over HTTPS.
const overHttps = (req) => Boolean(req.socket?.encrypted) || req.secureCookies === true;
/**
 * The different valid sessions a request presents, and the cookie name they came under.
 * Over HTTPS a valid `__Host-` cookie decides alone; the earlier name counts only while
 * the browser has no such cookie yet. Plain HTTP reads the earlier name only, since the
 * prefix means nothing there. Values `login` (Identity or LoginStore) does not know are
 * ignored: cookies ignore ports, so a page on another port of this host (a session
 * preview) can place a second value beside the real one.
 */
export function presentedSessions(req, login) {
  if (typeof login?.session !== "function")
    throw new TypeError("sessionToken needs the login to check each cookie");
  const valid = (name) =>
    [...new Set(sessionTokens(req, name))].filter((token) => login.session(token));
  const hosted = overHttps(req) ? valid(hostSessionCookie) : [];
  if (hosted.length) return { name: hostSessionCookie, tokens: hosted };
  return { name: sessionCookie, tokens: valid(sessionCookie) };
}
/**
 * The request's session token, else "". Two different valid sessions in one request are
 * never one browser's own sign-in, so neither is used: which of them a browser sends
 * first is not the owner's choice.
 */
export function sessionToken(req, login) {
  const { tokens } = presentedSessions(req, login);
  return tokens.length === 1 ? tokens[0] : "";
}
/** Every valid session under either cookie name, for sign-in and sign-out to end. */
function everySession(req, login) {
  const tokens = sessionCookieNames.flatMap((name) => sessionTokens(req, name));
  return [...new Set(tokens)].filter((token) => login.session(token));
}
// Call only after authorizeRequest has checked the Host and Origin.
export function directLocalRequest(req, config) {
  return (
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress) &&
    new Set([
      `127.0.0.1:${config.port}`,
      `localhost:${config.port}`,
      ...(config.devOrigins || []).map((origin) => new URL(origin).host),
    ]).has(req.headers.host) &&
    !Object.keys(req.headers).some(
      (key) =>
        key === "forwarded" ||
        key.startsWith("x-forwarded-") ||
        key.startsWith("tailscale-"),
    )
  );
}
/**
 * Who may create the owner account. Any tailnet member and, once users exist, anyone on
 * the plain network reaches the sign-in, so neither may claim the owner during a reset.
 */
export function setupAllowed(req, config, hasUsers) {
  if (directLocalRequest(req, config)) return true;
  if (req.trustBranch === "tailscale")
    return (
      typeof config.ownerLogin === "string" &&
      req.headers["tailscale-user-login"] === config.ownerLogin
    );
  // A headless install sets up its owner over the network before any user exists.
  return req.trustBranch === "network" && !hasUsers;
}
/**
 * Whether creating the owner needs the setup code: over the plain network, where
 * reaching the page proves nothing about who asks. The computer itself and the owner's
 * own Tailscale login need none.
 */
export const setupNeedsCode = (req, config) =>
  !directLocalRequest(req, config) && req.trustBranch === "network";
/**
 * The attempt windows a sign-in counts against. Tailscale Serve proxies every tailnet
 * device from loopback, so each tailnet login gets its own window, apart from the
 * local machine's; plain network requests count per address and, since an address is
 * easy to change, together against one shared window. A local process can send
 * the login header itself, so every other tailnet request also counts against one
 * shared window: rotating forged logins never escapes it. An attempt that either
 * window refuses counts against neither, so it creates no fresh window. The owner's
 * login keeps only its own fixed window, which is never evicted: other tailnet members
 * filling the shared one never lock him out of signing in remotely, and no flood of
 * forged logins resets his limit. The local window stays his way in either way.
 */
export function attemptSource(req, config = {}) {
  if (req.trustBranch === "tailscale") {
    const login = req.headers["tailscale-user-login"];
    if (typeof config.ownerLogin === "string" && login === config.ownerLogin)
      return ownerTailnetAttempts;
    return [`tailscale:${login}`, tailnetAttempts];
  }
  if (req.trustBranch === "local") return localAttempts;
  return [`network:${req.socket.remoteAddress}`, networkAttempts];
}
// Secure only when the transport is TLS or the request uses the HTTPS Tailscale host.
export function cookieOptions(req, config) {
  const tailscaleHttps =
    req.trustBranch === "tailscale" && config.remoteUrl?.startsWith("https://");
  return {
    httpOnly: true,
    sameSite: "strict",
    secure: Boolean(req.socket.encrypted) || Boolean(tailscaleHttps),
    path: "/",
  };
}
/** Sets the session cookie under the name the transport allows. */
function setSession(req, res, config, token, maxAge) {
  const options = cookieOptions(req, config);
  res.cookie(options.secure ? hostSessionCookie : sessionCookie, token, {
    ...options,
    maxAge,
  });
  // Over HTTPS the session lives under the prefixed name only.
  if (options.secure) res.cookie(sessionCookie, "", { ...options, maxAge: 0 });
}
function clearSessions(req, res, config) {
  const options = cookieOptions(req, config);
  // A browser accepts the prefixed name, also to clear it, only with Secure.
  for (const name of options.secure ? sessionCookieNames : [sessionCookie])
    res.cookie(name, "", { ...options, maxAge: 0 });
}
/**
 * The request's session token after putting its cookies in order: two different valid
 * sessions are cleared, so the browser signs in again, and a session an HTTPS request
 * still carries under the earlier name moves to the prefixed one.
 */
function settledToken(req, res, login, config) {
  const { name, tokens } = presentedSessions(req, login);
  if (tokens.length > 1) {
    clearSessions(req, res, config);
    return "";
  }
  const token = tokens[0] || "";
  if (token && name === sessionCookie && cookieOptions(req, config).secure)
    setSession(req, res, config, token, idleDuration);
  return token;
}
export function loginRoutes(
  login,
  effective,
  { notifications, setupCode, audit, onError } = {},
) {
  const router = express.Router();
  const audited = loginAudit(audit, { onError });
  const principal = (token) => principalOf(login.session(token));
  // The browser's push device (useNotifications): it follows who is signed in on it.
  const device = (req, token, others) => {
    const session = token && login.session(token);
    if (!session || typeof req.body?.deviceId !== "string") return;
    const principal = principalOf(session);
    notifications?.forgetDevice(req.body.deviceId, {
      userId: principal.role === "user" ? principal.userId : null,
      others,
    });
  };
  router.use(express.json({ limit: "4kb", strict: true }));
  const status = (req, res) => {
    const signedIn = login.describe(settledToken(req, res, login, effective()));
    const canSetup = !login.configured && setupAllowed(req, effective(), login.hasUsers);
    const needsCode = canSetup && setupNeedsCode(req, effective());
    // The code exists from the first visit on, for the setup-code command to print.
    if (needsCode) setupCode?.current();
    return {
      configured: login.configured,
      authenticated: Boolean(signedIn.role),
      canSetup,
      // The command that prints it on the server, without the installation's paths.
      ...(needsCode
        ? {
            needsSetupCode: true,
            setupCodeCommand: operatorCommand("setupCode", "", { bare: true }),
          }
        : {}),
      ...signedIn,
    };
  };
  const cookie = (req, res, token) =>
    setSession(req, res, effective(), token, idleDuration);
  // Ends every session the browser presents, not only the one it would be signed in as.
  const revokePresented = (req) => {
    for (const token of everySession(req, login)) login.revoke(token);
  };
  router.get("/status", (req, res) => res.json(status(req, res)));
  router.post("/setup", async (req, res) => {
    if (!login.configured && !setupAllowed(req, effective(), login.hasUsers))
      throw loginProblem("LOGIN_SETUP_LOCAL_ONLY");
    const source = attemptSource(req, effective());
    if (
      !login.configured &&
      setupNeedsCode(req, effective()) &&
      !setupCode?.matches(req.body?.setupCode)
    ) {
      // A wrong code is an attempt like a wrong password; a used-up window answers 429.
      audited.attempt(req, source, () => login.throttle(source));
      audited.failed(req, "setup-code");
      throw loginProblem("LOGIN_SETUP_CODE_INVALID");
    }
    const token = await audited.attempt(req, source, () => login.setup(req.body, source));
    setupCode?.clear();
    audited.ownerCreated(req);
    cookie(req, res, token);
    res.status(201).json({ authenticated: true });
  });
  router.post("/login", async (req, res) => {
    const source = attemptSource(req, effective());
    const token = await audited.attempt(req, source, () => login.login(req.body, source));
    audited.signedIn(req, principal(token));
    revokePresented(req);
    device(req, token, true);
    cookie(req, res, token);
    res.json({ authenticated: true });
  });
  router.post("/logout", (req, res) => {
    const token = sessionToken(req, login);
    device(req, token, false);
    if (token) audited.signedOut(req, principal(token));
    revokePresented(req);
    clearSessions(req, res, effective());
    res.sendStatus(204);
  });
  router.use((error, _req, res, _next) => {
    const expected = Object.hasOwn(loginErrors, error.code) && loginErrors[error.code];
    if (expected) {
      if (expected.status === 429) res.setHeader("Retry-After", "60");
      return res
        .status(expected.status)
        .json({ code: error.code, error: expected.message });
    }
    // Parser failures retain their client status; unexpected failures never expose diagnostics.
    const parserStatuses = {
      "entity.too.large": 413,
      "entity.parse.failed": 400,
      "charset.unsupported": 415,
      "encoding.unsupported": 415,
      "request.aborted": 400,
      "request.size.invalid": 400,
    };
    const status = Object.hasOwn(parserStatuses, error.type)
      ? parserStatuses[error.type]
      : 500;
    res.status(status).json({ code: "LOGIN_FAILED", error: copy.failed });
  });
  return router;
}
export function requireLogin(login, effective) {
  return (req, res, next) => {
    if (
      (req.method === "GET" || req.method === "HEAD") &&
      req.path === "/health" &&
      directLocalRequest(req, effective())
    )
      return next();
    const token = settledToken(req, res, login, effective());
    const session = login.require(token);
    // WebSocket upgrades cannot set cookies; the next page request carries the renewal.
    const maxAge = login.renew(session);
    if (maxAge) setSession(req, res, effective(), token, maxAge);
    const cleanup = login.watch(session, () => res.destroy());
    res.once("close", cleanup);
    req.principal = principalOf(session);
    next();
  };
}
