// Reminders: a session sets a text and a time; when it is due, the text comes back to
// that session as a prompt (target "session") or to the owner as a notification
// (target "owner"). The schedule lives in storage key "reminders", so it survives
// restarts; reminders that fell due while the mod was down fire once on start.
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
let resolveReady;
const ready = new Promise((resolve) => {
  resolveReady = resolve;
});

const newId = () =>
  randomBytes(6)
    .toString("base64url")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "x");
const save = () => host.storage.set(KEY, reminders);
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

// Arms one timer for the next due reminder (at most one tick away).
function schedule() {
  clearTimeout(timer);
  const next = Math.min(...reminders.map((item) => Date.parse(item.dueAt)), Infinity);
  const wait = Math.max(0, Math.min(next - Date.now(), TICK_MS));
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
  try {
    const now = Date.now();
    for (const item of reminders.filter((entry) => Date.parse(entry.dueAt) <= now)) {
      try {
        await deliver(item);
      } catch (error) {
        // For example MOD_BUSY or MOD_RATE_LIMIT: keep it and retry on the next tick.
        console.error(`Reminder ${item.id} not delivered (${error.code}); retrying.`);
        continue;
      }
      reminders = reminders.filter((entry) => entry.id !== item.id);
      await save();
    }
  } finally {
    firing = false;
    schedule();
  }
}

const host = connect({
  tools: {
    async set(input, session) {
      await ready;
      const dueAt = dueAtOf(input);
      if (reminders.length >= MAX_OPEN)
        throw new Error(
          `There are already ${MAX_OPEN} open reminders; cancel some first.`,
        );
      const item = {
        id: newId(),
        text: input.text,
        dueAt: dueAt.toISOString(),
        target: input.target,
        sessionId: session.id,
      };
      reminders.push(item);
      await save();
      schedule();
      return { id: item.id, dueAt: item.dueAt };
    },
    async list(_input, session) {
      await ready;
      const own = reminders.filter((item) => item.sessionId === session.id);
      own.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
      return { reminders: own.map(view) };
    },
    async cancel(input, session) {
      await ready;
      const found = reminders.find(
        (item) => item.id === input.id && item.sessionId === session.id,
      );
      if (!found) throw new Error(`No reminder ${input.id} of this session is open.`);
      reminders = reminders.filter((item) => item !== found);
      await save();
      schedule();
      return { cancelled: found.id };
    },
  },
  async onStart() {
    try {
      const { value } = await host.storage.get(KEY);
      reminders = Array.isArray(value) ? value : [];
    } finally {
      resolveReady();
    }
    // Overdue reminders (due while the mod was down) fire now, once.
    await fireDue();
  },
});
