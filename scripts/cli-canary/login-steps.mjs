// The run of the login check: which checks follow each other, how often one is tried and
// what a failure means. All of it goes through the HTTP API of a running AgentPier as
// the browser uses it (login-chat.mjs, login-features.mjs).
import { setTimeout as delay } from "node:timers/promises";
import { createChat } from "./login-chat.mjs";
import { codeWord, featureChecks } from "./login-features.mjs";
import { accountId } from "./login-folder.mjs";
import { limitProblems } from "./login-usage.mjs";
import { CHECKS, CannotRun, NotFollowed, usedUp } from "./login-verdict.mjs";

const LIMITS = {
  limits: 90_000,
  start: 90_000,
  settle: 3_000,
  picker: 20_000,
  reload: 90_000,
  subagent: 240_000,
  compact: 240_000,
  pipeline: 300_000,
  // Until Codex has surely started a command of 20 s.
  command: 7_000,
  warning: 5_000,
};
const hosts = { claude: "https://api.anthropic.com/", codex: "https://chatgpt.com/" };
/** These belong to every run: nothing else can be judged without them. */
export const ALWAYS = ["sign-in", "session"];
const WITHOUT_SESSION = ["sign-in", "limits", "session", "limit-notice"];

/** Whether the provider of `cli` can be reached at all; true when that is not known. */
export async function reachable(cli, { env = process.env, fetchImpl = fetch } = {}) {
  // Node would not go through the proxy the CLI goes through.
  if (["HTTPS_PROXY", "https_proxy"].some((name) => env[name])) return true;
  try {
    await fetchImpl(hosts[cli], { method: "HEAD", signal: AbortSignal.timeout(10_000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs the checks for `cli` and fills `checks`; with `only`, those and what they need.
 * Resolves the reason the remaining ones could not run, or null. What the CLI says goes
 * to `log` alone. `rawLimits()` resolves the CLI's own answer about its plan limits.
 */
export async function runChecks({
  cli,
  request,
  live,
  rawLimits,
  project,
  checks,
  only = null,
  deadline,
  log,
  signal,
  probe = () => reachable(cli),
  answerMs = 180_000,
  // How long a CLI that waits again may leave its transcript behind.
  quietMs = 5_000,
  pollMs = 500,
  // Before another run: a provider that refused one request may take the next.
  againMs = 15_000,
  limits = LIMITS,
}) {
  const account = accountId(cli);
  const selected = (name) => !only || only.includes(name) || ALWAYS.includes(name);
  const word = codeWord("harbor");
  // The session knows the code word.
  let told = false;
  // The session may be left in any state by a check that did not pass.
  let used = false;

  const goOn = () => {
    if (signal?.aborted) throw new CannotRun("stopped");
    if (Date.now() > deadline) throw new CannotRun("time");
  };
  /** The first truthy value of `read`, asked until `limit`. */
  async function until(what, limit, read) {
    const end = Date.now() + limit;
    for (;;) {
      goOn();
      const value = await read();
      if (value) return value;
      if (Date.now() > end) throw new Error(`Waited ${limit / 1000} s for ${what}.`);
      await delay(pollMs);
    }
  }
  const chat = createChat({
    ...{ cli, request, live, project, log, until, limits, answerMs, quietMs },
  });
  /** What AgentPier made of a usage limit or a warning of one; a miss is a finding. */
  const noticed = (recognized) => {
    log(`A usage limit, recognized: ${recognized}\n`);
    if (checks["limit-notice"] !== "failed")
      checks["limit-notice"] = recognized ? "passed" : "failed";
  };

  const signedIn = async () =>
    (await request("GET", `/api/accounts/${account}/auth-status`)).state;
  const planOf = async () =>
    (await request("GET", "/api/accounts/limits")).accounts.find(
      ({ id }) => id === account,
    );

  /** Logs what can be seen after `error` and throws when it is not the release's fault. */
  async function explain(error) {
    goOn();
    log(`${error.stack}\n`);
    if (!(await probe())) throw new CannotRun("no-network");
    const seen = await chat.limitSeen();
    if (seen?.reason === "plan-limit") noticed(seen.recognized);
    if (seen?.reason) throw new CannotRun(seen.reason);
    if ((await signedIn().catch(() => null)) === "unauthenticated")
      throw new CannotRun("login-expired");
    if (usedUp((await planOf().catch(() => null))?.limits ?? []))
      throw new CannotRun("plan-limit");
  }

  /**
   * Tries one check until it passes once, fails twice or is twice not followed by the
   * model; resolves whether it passed.
   */
  async function check(name, action) {
    if (!selected(name)) return false;
    const count = { failed: 0, "not-followed": 0 };
    for (let tries = 0; ; tries++) {
      let cause;
      try {
        if (tries) await delay(againMs, null, { signal }).catch(goOn);
        goOn();
        log(`===== ${name}${tries ? ", again" : ""}\n`);
        await action(tries);
        checks[name] = count.failed ? "flaky" : "passed";
        return true;
      } catch (error) {
        cause = error;
      }
      used = true;
      if (cause instanceof NotFollowed) {
        log(`${cause.message}\n`);
        await chat.record();
        count["not-followed"]++;
      } else if (!(cause instanceof CannotRun)) {
        count.failed++;
        cause = await explain(cause).then(
          () => null,
          (reason) => reason,
        );
      }
      if (cause && !(cause instanceof NotFollowed)) {
        // Without the time for another run, what failed once is the finding.
        const over = cause instanceof CannotRun && cause.reason === "time";
        if (!over || !count.failed) throw cause;
        checks[name] = "failed";
        throw cause;
      }
      const verdict = Object.keys(count).find((kind) => count[kind] === 2);
      if (verdict) {
        checks[name] = verdict;
        return false;
      }
    }
  }

  async function checkSignIn() {
    const state = await signedIn();
    if (state === "unauthenticated") throw new CannotRun("login-expired");
    if (state !== "authenticated") throw new Error(`The sign-in status is ${state}.`);
  }

  async function checkLimits() {
    await request("POST", "/api/accounts/limits/refresh");
    const seen = await until("the plan limits", limits.limits, async () => {
      const { refreshing, accounts } = await request("GET", "/api/accounts/limits");
      const entry = accounts.find(({ id }) => id === account);
      // An account without a plan is left out of the list.
      return !refreshing && (entry ?? { state: "noPlan" });
    });
    if (seen.state === "noPlan") throw new CannotRun("no-plan");
    if (seen.state === "signedOut") throw new CannotRun("login-expired");
    if (seen.state !== "ok") throw new Error(`The plan limits are ${seen.state}.`);
    const raw = await rawLimits();
    log(`Shown: ${JSON.stringify(seen.limits)}\nThe CLI: ${JSON.stringify(raw)}\n`);
    const problems = limitProblems(cli, seen.limits, raw);
    if (problems.length) throw new Error(`The plan limits show: ${problems.join(", ")}.`);
    if (usedUp(seen.limits)) throw new CannotRun("plan-limit");
  }

  async function newSession() {
    told = false;
    used = true;
    await chat.start();
    used = false;
  }
  const first = `The code word is ${word}. Reply with the code word only.`;
  const answered = (rows) =>
    rows.some(({ role, text }) => role === "assistant" && text?.includes(word));
  async function checkAnswer() {
    const { done } = await chat.turn(first, { done: answered });
    if (!done) throw new Error("The chat shows no answer with the code word.");
    told = true;
  }
  /** Tells a session that has not heard it the code word. */
  const remember = async () => {
    if (!told) await checkAnswer();
  };
  async function checkReload() {
    await remember();
    await chat.reload();
    const { done } = await chat.turn(
      "Which code word did I tell you? Reply with the code word only.",
      { done: answered },
    );
    if (!done) throw new Error("The conversation is lost after the reload.");
  }

  const features = featureChecks({
    ...{ cli, chat, request, project, until, limits, log, word, remember, noticed },
    answerMs,
  });
  // In this order: what most others need first, what changes the conversation last.
  const inChat = {
    models: chat.listModels,
    answer: checkAnswer,
    reload: checkReload,
    ...features,
  };

  try {
    await check("sign-in", checkSignIn);
    await check("limits", checkLimits);
    const wanted = Object.keys(CHECKS).filter(
      (name) => selected(name) && !WITHOUT_SESSION.includes(name),
    );
    if (!wanted.length) return null;
    if (!(await check("session", newSession))) return null;
    let answers = true;
    for (const name of wanted) {
      // Without an answer there is nothing more to see in the chat.
      if (!answers && name !== "pipeline") continue;
      const passed = await check(name, async () => {
        if (used || !chat.open) await newSession();
        await inChat[name]();
        const warned = await chat.warningSeen();
        if (warned !== null) noticed(warned);
      });
      if (name === "answer") answers = passed;
    }
    return null;
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    log(`${error.message}\n`);
    return error.reason;
  } finally {
    await chat.stop();
  }
}
