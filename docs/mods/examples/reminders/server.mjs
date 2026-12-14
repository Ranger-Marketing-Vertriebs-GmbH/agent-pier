// Reminders: a session sets a text and a time; when it is due, the text comes back to
// that session as a prompt (target "session") or to the owner as a notification
// (target "owner"). The schedule lives in storage key "reminders", so it survives
// restarts; reminders that fell due while the mod was down fire on start. Delivery is
// at least once: a crash between delivering and saving fires a reminder again.
import { randomBytes } from "node:crypto";
import { connect } from "./agentpier-mod.mjs";

const KEY = "reminders";
const MAX_OPEN = 200;
const MAX_MINUTES = 525600;
// Re-check at least this often: a failed delivery is retried on the next tick.
const TICK_MS = 60_000;

let reminders = [];
let timer = null;
let firing = false;
let saving = Promise.resolve();
let resolveReady;
const ready = new Promise((resolve) => {
  resolveReady = resolve;
});

// Every change goes through here: saves run one after another (an older snapshot can
// never land after a newer one), and memory changes only once the save succeeded.
function change(next) {
  const run = saving.then(async () => {
    const list = next(reminders);
    await host.storage.set(KEY, list);
    reminders = list;
    return list;
  });
  saving = run.catch(() => {});
  return run;
}

function newId(list) {
  for (;;) {
    const id = randomBytes(5).toString("hex");
    if (!list.some((item) => item.id === id)) return id;
  }
}

const view = ({ id, text, dueAt, target }) => ({ id, text, dueAt, target });

function dueAtOf(input) {
  const hasAt = input.at !== undefined;
  const hasMinutes = input.inMinutes !== undefined;
  if (hasAt === hasMinutes)
    throw new Error(
      'Give either "at" (an ISO time) or "inMinutes", not both and not neither.',
    );
  if (hasMinutes) {
    if (!(input.inMinutes >= 0 && input.inMinutes <= MAX_MINUTES))
      throw new Error(`"inMinutes" must be between 0 and ${MAX_MINUTES}.`);
    return new Date(Date.now() + input.inMinutes * 60_000);
  }
  const time = Date.parse(input.at);
  if (Number.isNaN(time))
    throw new Error('"at" must be an ISO time, for example 2030-01-31T09:00:00+01:00.');
  return new Date(time);
}

// Arms one timer for the next due reminder (at most one tick away). After a failed
// delivery, `retry` waits a full tick instead of trying the due reminder again at once.
function schedule(retry = false) {
  clearTimeout(timer);
  const next = Math.min(...reminders.map((item) => Date.parse(item.dueAt)), Infinity);
  const wait = retry ? TICK_MS : Math.max(0, Math.min(next - Date.now(), TICK_MS));
  timer = setTimeout(() => {
    fireDue().catch((error) => console.error("Firing reminders failed:", error));
  }, wait);
}

async function deliver(item) {
  if (item.target === "owner") {
    await host.notify("Reminder", item.text);
    return;
  }
  // "notified" or delivered: false means AgentPier told the owner instead: done too.
  await host.sessions.start({ sessionId: item.sessionId, text: item.text });
}

async function fireDue() {
  if (firing) return;
  firing = true;
  let failed = false;
  try {
    const now = Date.now();
    for (const item of reminders.filter((entry) => Date.parse(entry.dueAt) <= now)) {
      try {
        await deliver(item);
      } catch (error) {
        // For example MOD_BUSY or MOD_RATE_LIMIT: keep it and retry on the next tick.
        console.error(`Reminder ${item.id} not delivered (${error.code}); retrying.`);
        failed = true;
        continue;
      }
      try {
        await change((list) => list.filter((entry) => entry.id !== item.id));
      } catch (error) {
        // Delivered but not removed: it fires again later (at least once).
        console.error(`Reminder ${item.id} delivered but not removed:`, error);
        failed = true;
      }
    }
  } finally {
    firing = false;
    schedule(failed);
  }
}

const host = connect({
  tools: {
    async set(input, session) {
      await ready;
      const dueAt = dueAtOf(input).toISOString();
      let created;
      await change((list) => {
        if (list.length >= MAX_OPEN)
          throw new Error(
            `There are already ${MAX_OPEN} open reminders; cancel some first.`,
          );
        created = {
          id: newId(list),
          text: input.text,
          dueAt,
          target: input.target,
          sessionId: session.id,
        };
        return [...list, created];
      });
      schedule();
      return { id: created.id, dueAt };
    },
    async list(_input, session) {
      await ready;
      const own = reminders.filter((item) => item.sessionId === session.id);
      own.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
      return { reminders: own.map(view) };
    },
    async cancel(input, session) {
      await ready;
      await change((list) => {
        const found = list.some(
          (item) => item.id === input.id && item.sessionId === session.id,
        );
        if (!found) throw new Error(`No reminder ${input.id} of this session is open.`);
        return list.filter((item) => item.id !== input.id);
      });
      schedule();
      return { cancelled: input.id };
    },
  },
  async onStart() {
    let value;
    try {
      ({ value } = await host.storage.get(KEY));
    } catch (error) {
      // Running with an empty schedule would overwrite the stored one on the next
      // change: exit, and AgentPier restarts the mod after a pause.
      console.error("Cannot load the reminders; exiting:", error);
      process.exit(1);
    }
    reminders = Array.isArray(value) ? value : [];
    resolveReady();
    // Overdue reminders (due while the mod was down) fire now.
    await fireDue();
  },
});
