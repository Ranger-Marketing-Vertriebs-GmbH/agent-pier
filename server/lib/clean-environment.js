import { withUtf8Locale } from "./session-locale.js";

/**
 * Names the session tools door's certificate in the environment of a session it
 * admitted (SessionToolsDoor#admit), beside the CLI's extra-CA variable that names the
 * same file. An AgentPier started from inside such a session (a stage or dev instance)
 * recognises that value as the outer door's, not as a CA of its operator.
 */
export const SESSION_TOOLS_CA_VARIABLE = "AGENTPIER_SESSION_TOOLS_CA";
const doorTrustVariables = ["NODE_EXTRA_CA_CERTS", "CODEX_CA_CERTIFICATE"];

/**
 * `env` without the outer session tools door's trust: the marker, and each CA variable
 * whose value is the file the marker names. `env` itself when there is no marker.
 */
export function withoutSessionToolsCa(env) {
  const marker = env?.[SESSION_TOOLS_CA_VARIABLE];
  if (marker === undefined) return env;
  const rest = { ...env };
  delete rest[SESSION_TOOLS_CA_VARIABLE];
  for (const name of doorTrustVariables) if (rest[name] === marker) delete rest[name];
  return rest;
}

/**
 * Removes the outer door's trust from `env` in place (the server's own process.env at
 * startup), so every reader of the CA variables and every program it starts sees only
 * the operator's settings.
 */
export function dropSessionToolsCa(env = process.env) {
  const clean = withoutSessionToolsCa(env);
  if (clean === env) return;
  for (const name of [SESSION_TOOLS_CA_VARIABLE, ...doorTrustVariables])
    if (!(name in clean)) delete env[name];
}

/**
 * The environment a program AgentPier starts gets from the service's own: the
 * variables below and nothing else, with a UTF-8 locale and a colour terminal. It
 * lives in a module without npm dependencies, because the installer scripts load it
 * (through the Android device paths) before `npm ci` has run.
 */
export function cleanEnvironment(input = process.env, { ownSshAgent = true } = {}) {
  const source = withoutSessionToolsCa(input) ?? {};
  const env = {};
  for (const key of [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "SSH_AUTH_SOCK",
    "DISPLAY",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    // Codex's own variable for a CA bundle; it reads SSL_CERT_FILE otherwise.
    "CODEX_CA_CERTIFICATE",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
  ])
    // A session may be launched without the owner's own agent (`ownSshAgent: false`).
    if (typeof source[key] === "string" && (ownSshAgent || key !== "SSH_AUTH_SOCK"))
      env[key] = source[key];
  return { ...withUtf8Locale(env), TERM: "xterm-256color", COLORTERM: "truecolor" };
}
