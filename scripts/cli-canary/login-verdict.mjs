// What the login check may say. Every text that leaves it is one of these: an answer of
// a CLI can name the account, so it goes to the local log and nowhere else.
import { stripVTControlCharacters } from "node:util";

export const CHECKS = {
  "sign-in": "sign-in status",
  limits: "plan limits",
  session: "session start",
  models: "model list",
  answer: "answer in the chat",
  reload: "reload and memory of the conversation",
  switch: "switching model and effort",
  approval: "commands and file changes with approval",
  live: "running answer shown live",
  queue: "message sent during an answer",
  stop: "stopping a running answer",
  question: "question with choices",
  image: "uploaded picture",
  subagent: "subagent in the task list",
  usage: "token and context numbers",
  compact: "/compact and memory after it",
  pipeline: "pipeline run with one stage",
  // Only a plan that runs low shows one.
  "limit-notice": "usage limit or its warning recognized",
};

const signIn = (cli) => `node scripts/cli-canary/login-check.mjs --login ${cli}`;
/** Why a check could not run, as the sentence it prints (`name`: the CLI's). */
export const REASONS = {
  "not-signed-in": (name, cli) =>
    `${name} is not signed in for this check. Sign in with: ${signIn(cli)}`,
  "login-expired": (name, cli) =>
    `The login of this check has expired or is no longer accepted by ${name}. Sign in again with: ${signIn(cli)}`,
  "no-plan": (name, cli) =>
    `The login of this check is not one of a subscription. Sign in with a plan: ${signIn(cli)}`,
  "no-network": () => "There is no network connection to npm or the provider.",
  "plan-limit": () =>
    "The plan of this login has reached its usage limit. Run the check again after the reset.",
  provider: () => "The provider had a fault of its own. Run the check again later.",
  busy: (name) => `Another login check of ${name} is running.`,
  tmux: () => "tmux is not installed.",
  install: (name) =>
    `This release of ${name} could not be installed or started here. Whether the release is at fault says the CLI canary.`,
  server: () => "The temporary AgentPier did not start.",
  version: (name) => `${name} changed its version during the check.`,
  login: (name) => `The sign-in of ${name} was not completed.`,
  messages: () => "The check used up the messages one run may send.",
  time: () => "The time for the check was up.",
  stopped: () => "The check was stopped.",
  internal: () => "The check failed by itself.",
};

/** The check cannot go on, for a `reason` that says nothing against the release. */
export class CannotRun extends Error {
  constructor(reason, options) {
    super(`Could not run: ${reason}`, options);
    this.reason = reason;
  }
}

/** The model did something else than it was asked: says nothing about the release. */
export class NotFollowed extends Error {}

const SIGNS = [
  [
    "login-expired",
    /please run \/login|run `?codex login|oauth (?:access )?token (?:has )?(?:been )?(?:expired|revoked)|invalid (?:authentication credentials|bearer token)|failed to refresh token: 4\d\d|(?:access|refresh) token (?:could not be refreshed|was already used|has expired|was revoked)|session has (?:expired|ended)[^\n]{0,40}(?:log|sign) ?in|(?:log|sign) in again|authentication_error|\b401 unauthorized/i,
  ],
  [
    "plan-limit",
    /you['’]ve (?:hit|reached) your [^\n·]{0,40}limit|\b(?:usage|session|weekly|5-hour) limit reached|usage_limit_reached|usage_not_included|out of (?:extra usage|credits)/i,
  ],
  [
    "no-network",
    /\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\b|unable to connect to (?:the )?api|dns error|failed to lookup address|check your (?:internet|network) connection|error sending request for url/i,
  ],
  [
    "provider",
    /\boverloaded(?:_error)?\b|\bapi error:? \(?5\d\d|\b(?:500 internal server error|502 bad gateway|503 service unavailable|504 gateway timeout)|selected model is at capacity|failed to refresh token: 5\d\d|experiencing high (?:demand|load)/i,
  ],
];

/** The reason `text` (an error in the chat, the screen) gives for a failure, or null. */
export function reasonIn(text) {
  const plain = stripVTControlCharacters(text ?? "").replace(/\s+/g, " ");
  return SIGNS.find(([, sign]) => sign.test(plain))?.[0] ?? null;
}

/**
 * Whether a screen warns of a limit that is near, read more loosely than AgentPier does:
 * it must recognize what this finds.
 */
export const namesLimitWarning = (screen) =>
  /\d+% (?:of your [^\n·]{0,30}(?:limit|usage)|left[^\n]{0,30}limit)|approaching (?:your )?[^\n·]{0,20}(?:limit|usage)|less than \d+% of your/i.test(
    stripVTControlCharacters(screen),
  );

/** Whether a limit of the whole plan is used up; one of a single model is not that. */
export const usedUp = (limits) =>
  limits.some(({ model, usedPercent }) => model === null && usedPercent >= 100);

const SCHEMA = 2;
/**
 * The result, built from our own names and the version alone. With `only`, the checks
 * left out are named as such. A model that did not do what was asked is no finding, and
 * no pass either.
 */
export function resultOf({ cli, version, commit, system, checks, reason, only = null }) {
  const states = Object.values(checks);
  const incomplete = states.includes("not-followed") && "incomplete";
  const failed = states.includes("failed") && "failed";
  const rest = (check) => {
    if (check === "limit-notice") return "not-met";
    return !only || only.includes(check) ? "not-run" : "not-selected";
  };
  return {
    schema: SCHEMA,
    cli,
    version,
    commit,
    system,
    status: failed || (reason && "error") || incomplete || "passed",
    partial: only !== null,
    // With a finding too: why the checks after it did not run.
    reason: reason ?? null,
    checks: Object.keys(CHECKS).map((check) => ({
      check,
      status: checks[check] ?? rest(check),
    })),
  };
}

export const exitCode = ({ status }) =>
  ({ passed: 0, failed: 1, error: 2, incomplete: 3 })[status];

/** The result as lines for the terminal. */
export function describe({ cli, version, status, partial, reason, checks }, name) {
  const words = {
    passed: "passed",
    flaky: "passed after a failure (flaky)",
    failed: "FAILED twice",
    "not-followed": "not judged, the model did not do what was asked",
    "not-run": "not run",
    "not-met": "no limit was met",
  };
  const what = partial ? "The chosen part of the login check" : "The login check";
  const head = {
    passed: `${what} passed.`,
    failed: `${what} found a fault.`,
    error: `${what} could not run.`,
    incomplete: `${what} found no fault but did not judge everything.`,
  }[status];
  return [
    `${name} ${version ?? "(version unknown)"}`,
    ...checks
      .filter(({ status: state }) => state !== "not-selected")
      .map(({ check, status: state }) => `  ${CHECKS[check]}: ${words[state]}`),
    [head, reason && REASONS[reason](name, cli)].filter(Boolean).join(" "),
  ].join("\n");
}
