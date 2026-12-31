// The live `accounts.limits` topic, owner only like the accounts routes: the plan
// limits GET /api/accounts/limits answers. Nothing is sampled for a browser:
// AccountPlanLimits asks the CLIs on its own timer and signals when a round starts,
// after each account and when it ends. Only a limit that ends changes the value
// without a signal, so the topic reads again when the next one does.
import { after } from "../sessions/live-state-topic.js";

const DAY_MS = 24 * 60 * 60_000;

/** The topic definition for LiveHub#define. */
export function accountLimitsTopic(
  services,
  { timers = { setTimeout, clearTimeout } } = {},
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
      const next = services.planLimits.nextExpiryIn();
      if (invalidate && next !== null) {
        // At most a day: a longer timer could overflow.
        const delay = Math.min(Math.max(next, 1000), DAY_MS);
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

// Per account: what decides whose plan it is, and its name.
const records = (accounts) =>
  new Map(
    accounts
      .list()
      .map(({ id, name, tool, provider, hasSecret }) => [
        id,
        { name, plan: JSON.stringify([tool, provider, hasSecret]) },
      ]),
  );

/**
 * Forgets and reads an account again when it is new or gone, when its provider or key
 * changed and once a login session of it has ended (it may be another plan now, and a
 * cancelled one looks the same). A new name only changes the view.
 */
export function followLimitAccounts(services, hub) {
  const { accounts, planLimits } = services;
  if (!planLimits) return;
  let known = records(accounts);
  after(accounts, "save", () => {
    const next = records(accounts);
    const before = known;
    known = next;
    let renamed = false;
    for (const id of new Set([...before.keys(), ...next.keys()])) {
      if (before.get(id)?.plan !== next.get(id)?.plan) planLimits.reread(id);
      else if (before.get(id).name !== next.get(id).name) renamed = true;
    }
    if (renamed) planLimits.changed();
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
