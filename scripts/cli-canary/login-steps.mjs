// The checks of the login check, through the HTTP API of a running AgentPier as the
// browser uses it. Two short messages are sent, each at most twice.
import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { accountId } from "./login-folder.mjs";
import { CannotRun, reasonIn, usedUp } from "./login-verdict.mjs";

/** Messages one run may send, whatever fails and is repeated. */
export const MAX_MESSAGES = 4;
// Fast and cheap, by the name the CLI takes or its picker shows.
const CLAUDE_MODEL = "haiku";
const CHEAP_CODEX = /\b(?:mini|nano|luna)\b/i;
const LOW_EFFORT = /^(?:minimal|low|light)\b/i;
// What a new session may ask before its first prompt, answered as a new user would.
const STARTUP_ANSWERS = {
  trust: "trust",
  securityNotes: "continue",
  autoModeDefault: "decline",
  autoModeBilling: "continue",
  addedFolder: "add",
  // Codex asks it for a model that has a successor.
  modelChoice: "existing",
};
const LIMITS = { limits: 90_000, start: 90_000, picker: 20_000, reload: 90_000 };
const hosts = { claude: "https://api.anthropic.com/", codex: "https://chatgpt.com/" };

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
 * Runs the checks for `cli` with `request(method, route, body)` and fills `checks`.
 * Resolves the reason the remaining ones could not run, or null. What the CLI says goes
 * to `log` alone.
 */
export async function runChecks({
  cli,
  request,
  project,
  checks,
  deadline,
  log,
  signal,
  probe = () => reachable(cli),
  answerMs = 120_000,
  pollMs = 500,
  // Before a second run: a provider that refused one request may take the next.
  againMs = 15_000,
  limits = LIMITS,
}) {
  const account = accountId(cli);
  const word = `harbor${randomInt(1000, 10_000)}`;
  let session = null;
  let messages = 0;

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
  const at = (route) => `/api/sessions/${session.id}${route}`;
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
    const seen = [];
    if (session) {
      const chat = await request("GET", at("/chat")).catch(() => null);
      const screen = await request("GET", at("/screen")).catch(() => null);
      log(`Chat: ${JSON.stringify(chat?.messages)}\nScreen:\n${screen?.text}\n`);
      const last = chat?.messages?.findLast(({ role }) => role === "assistant");
      if (last?.notice === "usage-limit") throw new CannotRun("plan-limit");
      seen.push(last?.text, screen?.text);
    }
    for (const text of seen) {
      const reason = reasonIn(text);
      if (reason) throw new CannotRun(reason);
    }
    if ((await signedIn().catch(() => null)) === "unauthenticated")
      throw new CannotRun("login-expired");
    if (usedUp((await planOf().catch(() => null))?.limits ?? []))
      throw new CannotRun("plan-limit");
  }

  /** Runs one check, a second time when it fails; resolves whether it passed. */
  async function check(name, action) {
    for (const last of [false, true]) {
      let cause;
      let failed = last;
      try {
        if (last) await delay(againMs, null, { signal }).catch(goOn);
        log(`===== ${name}${last ? ", again" : ""}\n`);
        await action();
        checks[name] = last ? "flaky" : "passed";
        return true;
      } catch (error) {
        cause = error;
      }
      if (!(cause instanceof CannotRun)) {
        failed = true;
        cause = await explain(cause).then(
          () => null,
          (reason) => reason,
        );
      }
      // Without the time for the second run, what failed once is the finding.
      if (cause instanceof CannotRun && !(failed && cause.reason === "time")) throw cause;
      if (cause) log(`${cause.stack}\n`);
      if (last || cause?.reason === "time") break;
    }
    checks[name] = "failed";
    return false;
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
    if (usedUp(seen.limits)) throw new CannotRun("plan-limit");
  }

  /** Answers what the CLI asks at its start; true once it waits for a prompt. */
  async function ready() {
    const { requests } = await request("GET", at("/requests"));
    const open = requests.find(({ status }) => status === "pending");
    if (open) {
      const dialog = open.subject?.dialog ?? "trust";
      if (dialog === "login") throw new CannotRun("login-expired");
      const choice = STARTUP_ANSWERS[dialog];
      if (!choice) throw new Error(`The CLI asks an unexpected question: ${dialog}.`);
      // It may have gone or changed meanwhile; the next look tells.
      await request("POST", at(`/requests/${open.id}/answer`), {
        choice,
        expectedRevision: open.revision,
      }).catch((error) => log(`${error.message}\n`));
      return false;
    }
    const { activity } = await request("GET", at("/reload"));
    if (activity.state === "stopped") throw new Error("The CLI ended at its start.");
    return activity.state === "idle";
  }

  async function stopSession() {
    if (!session) return;
    await request("POST", at("/stop"), {}, { stopping: true, timeout: 10_000 }).catch(
      (error) => log(`${error.message}\n`),
    );
    session = null;
  }

  async function startSession() {
    await stopSession();
    session = await request("POST", "/api/sessions", {
      accountId: account,
      cwd: project,
      name: "Login check",
      launchMode: "default",
      ...(cli === "claude" ? { nativeModelId: CLAUDE_MODEL } : {}),
    });
    await until("the prompt of the CLI", limits.start, ready);
  }

  const picker = (operation, body = {}) =>
    request("POST", at(`/models/${operation}`), body).then((state) => state.picker);
  async function closePicker() {
    await until("the model list to close", limits.picker, async () => {
      const { picker: open } = await request("GET", at("/models"));
      if (!open) return true;
      await picker("cancel", { token: open.token }).catch(() => {});
      return false;
    });
  }

  // A picker nobody could read stays open and takes every later key: a new session then.
  let pickerLeft = false;
  async function checkModels() {
    if (pickerLeft) await startSession();
    pickerLeft = true;
    const open = await picker("open");
    log(`Models: ${JSON.stringify(open?.options)}\n`);
    if (!open?.options.length) throw new Error("The model list was not recognized.");
    await closePicker();
    pickerLeft = false;
  }

  /** Codex takes a cheap model from its own list; any trouble leaves the one it has. */
  async function chooseCheapModel() {
    try {
      let open = await picker("open");
      const option = open?.options.find(({ label }) => CHEAP_CODEX.test(label));
      if (option)
        open = await picker("select", { token: open.token, optionId: option.id });
      if (option && open) {
        const effort = open.options.find(({ label }) => LOW_EFFORT.test(label));
        const optionId = effort?.id ?? open.selected;
        await picker("select", { token: open.token, optionId });
      }
      log(`Cheap model: ${option?.label ?? "none listed"}\n`);
    } catch (error) {
      log(`No cheap model chosen: ${error.message}\n`);
    }
    await closePicker().catch((error) => log(`${error.message}\n`));
  }

  /** Sends `text` in the chat and waits until an answer there holds the word. */
  async function ask(text) {
    const chat = async () => (await request("GET", at("/chat"))).messages ?? [];
    const before = new Set((await chat().catch(() => [])).map(({ id }) => id));
    if (++messages > MAX_MESSAGES) throw new Error("No message is left to send.");
    const { id, accountId: owner, tool, createdAt } = session;
    const receipt = await request("POST", at("/input"), {
      deliveryId: randomUUID(),
      deliveryScope: JSON.stringify([id, owner, tool, createdAt ?? null]),
      text,
      submit: true,
    });
    log(`Sent message ${messages}: ${JSON.stringify(receipt)}\n`);
    if (receipt.status === "rejected") throw new Error("The message was not delivered.");
    await until("an answer in the chat", answerMs, async () => {
      // A chat the CLI has not written yet is not there to read.
      const answers = (await chat().catch(() => [])).filter(
        (message) => message.role === "assistant" && !before.has(message.id),
      );
      if (answers.some(({ notice }) => notice === "usage-limit"))
        throw new CannotRun("plan-limit");
      const broken = answers.find(({ status }) => status === "failed");
      if (broken) throw new Error(`The turn failed: ${broken.text}`);
      return answers.some((answer) => answer.text?.toLowerCase().includes(word));
    });
    await until("the end of the turn", limits.start, ready);
  }

  async function reload() {
    // The second time the first reload may still be under way.
    if ((await request("GET", at("/reload"))).state !== "reloading")
      await request("POST", at("/reload"), {
        requestId: randomUUID(),
        mode: "now",
        interrupt: true,
      });
    await until("the reloaded conversation", limits.reload, async () => {
      const { state, error } = await request("GET", at("/reload"));
      if (state === "failed") throw new Error(`The reload failed: ${error}`);
      if (state === "completed") return true;
      // The session cannot be asked while its CLI is being replaced.
      await ready().catch((cause) => {
        if (cause instanceof CannotRun) throw cause;
      });
      return false;
    });
    await until("the prompt after the reload", limits.start, ready);
    await ask("Which code word did I tell you? Reply with the code word only.");
  }

  try {
    await check("sign-in", checkSignIn);
    await check("limits", checkLimits);
    if (!(await check("session", startSession))) return null;
    await check("models", checkModels);
    if (pickerLeft) {
      pickerLeft = false;
      await startSession().catch((error) => {
        if (error instanceof CannotRun) throw error;
        log(`${error.stack}\n`);
      });
    }
    if (cli === "codex") await chooseCheapModel();
    const first = `The code word is ${word}. Reply with the code word only.`;
    if (await check("answer", () => ask(first))) await check("reload", reload);
    return null;
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    log(`${error.message}\n`);
    return error.reason;
  } finally {
    await stopSession();
  }
}
