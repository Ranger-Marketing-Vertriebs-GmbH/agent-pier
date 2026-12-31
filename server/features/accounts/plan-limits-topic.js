// The live `accounts.limits` topic, owner only like the accounts routes: the plan
// limits GET /api/accounts/limits answers. Nothing is sampled for a browser:
// AccountPlanLimits asks the CLIs on its own timer and signals when a round starts,
// after each account and when it ends. Only a limit whose reset passes changes the
// value without a signal, so the topic reads again at the next reset.
import { after } from "../sessions/live-state-topic.js";

const DAY_MS = 24 * 60 * 60_000;

/** The topic definition for LiveHub#define. */
export function accountLimitsTopic(
  services,
  { timers = { setTimeout, clearTimeout }, now = Date.now } = {},
) {
  let invalidate = null;
  let timer = null;
  const cancel = () => {
    timers.clearTimeout(timer);
    timer = null;
  };
  return {
    name: "accounts.limits",
    mode: "state",
    authorize: (principal) => principal?.role === "owner",
    scopeKey: () => "owner",
    read: () => {
      const value = services.planLimits.view();
      cancel();
      const next = Math.min(
        ...value.accounts
          .flatMap(({ limits }) => limits.map(({ resetsAt }) => resetsAt))
          .filter((resetsAt) => resetsAt !== null),
      );
      if (invalidate && Number.isFinite(next)) {
        // At most a day: a longer timer could overflow.
        const delay = Math.min(Math.max(next - now(), 1000), DAY_MS);
        timer = timers.setTimeout(() => {
          timer = null;
          invalidate?.();
        }, delay);
        timer?.unref?.();
      }
      return value;
    },
    watch: (context) => {
      invalidate = context.invalidate;
      const stop = services.planLimits.onChange(() => context.invalidate());
      return () => {
        invalidate = null;
        cancel();
        stop();
      };
    },
  };
}

// What decides an account's row; any change of it counts as a write of the account.
const records = (accounts) =>
  new Map(
    accounts
      .list()
      .map(({ id, name, tool, provider, hasSecret }) => [
        id,
        JSON.stringify([name, tool, provider, hasSecret]),
      ]),
  );

/**
 * Forgets and reads an account again after each write of it and once a login session
 * of it has ended.
 */
export function followLimitAccounts(services, hub) {
  const { accounts, planLimits } = services;
  if (!planLimits) return;
  let known = records(accounts);
  after(accounts, "save", () => {
    const next = records(accounts);
    const written = [...new Set([...known.keys(), ...next.keys()])].filter(
      (id) => known.get(id) !== next.get(id),
    );
    known = next;
    for (const id of written) planLimits.reread(id);
  });
  let logins = new Map();
  const stop = services.operationsEvents?.onSessions?.((sessions) => {
    const running = new Map(
      (sessions || [])
        .filter(({ purpose, status }) => purpose === "login" && status === "running")
        .map((session) => [session.id, session.accountId]),
    );
    const ended = [...logins].filter(([id]) => !running.has(id));
    logins = running;
    for (const accountId of new Set(ended.map(([, id]) => id))) {
      services.accountAuthStatus.forget(accountId);
      planLimits.reread(accountId);
    }
  });
  hub.onClose(() => stop?.());
}
