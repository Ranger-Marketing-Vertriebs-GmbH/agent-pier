// Codex's question whether to leave an older model ("Try new model" / "Use existing
// model", 0.180.0). It comes before the first prompt of a start or a resume, once per
// older model and CODEX_HOME, and both answers are saved there; "Try new model" also
// makes the new model the default. Enter and Esc confirm the selected row ("Try new
// model" at first) and a digit answers at once, so no text may reach it: chat input is
// held, and the owner decides on a card.
import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs/promises";
import { problem } from "../../lib/storage.js";
import { requestCopy as copy } from "../../lib/i18n/de/requests.js";
import { cliDefinition, isCodingCli } from "../clis/catalog.js";
import { refreshHookBrowser } from "./codex-hook-browser.js";

const OPTIONS = [
  { id: "try", label: "Try new model" },
  { id: "existing", label: "Use existing model" },
];
const ROWS = [/^([› ]) 1\. Try new model$/, /^([› ]) 2\. Use existing model$/];
// "⌃c quit"; the name of the key may differ between systems.
const FOOTER = /^ {2}enter\/esc confirm · \S.{0,12} quit$/;
// How long after a launch the question may come up without any other signal.
const QUESTION_WINDOW_MS = 60_000;

/**
 * `{ dialog: "modelChoice", selected, text }` while the question is the last thing on
 * screen, or null. `text` is what Codex says about the new model.
 */
export function modelQuestionScreen(raw) {
  if (typeof raw !== "string" || raw.length > 64000) return null;
  const lines = stripVTControlCharacters(raw)
    .replaceAll("\u00a0", " ")
    .split("\n")
    .map((line) => line.trimEnd());
  const footer = lines.findLastIndex(Boolean);
  if (footer < 4 || !FOOTER.test(lines[footer]) || lines[footer - 1]) return null;
  const first = footer - 3;
  const rows = ROWS.map((row, index) => row.exec(lines[first + index]));
  if (rows.some((row) => !row)) return null;
  const selected = OPTIONS.filter((_, index) => rows[index][1] === "›");
  if (selected.length !== 1) return null;
  // Output from before Codex started may stand above its "Meet GPT-6 Sol".
  const title = lines.slice(0, first).findLastIndex((line) => /^ {2}Meet \S/.test(line));
  const text = lines
    .slice(Math.max(title, 0), first)
    .join("\n")
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");
  return { dialog: "modelChoice", selected: selected[0].id, text: text.slice(0, 2000) };
}

const candidate = (broker, session) =>
  isCodingCli(session?.tool) &&
  cliDefinition(session.tool).capabilities.hookTrust === true &&
  Boolean(session.nativeRequests?.enabled) &&
  session.status === "running" &&
  Boolean(broker.sessions.control);
const openCard = (broker, sessionId) =>
  [...broker.entries.values()].find(
    (entry) =>
      entry.sessionId === sessionId && entry.presentation === "codexStartupPrompt",
  );
// A reload that waits for its conversation waits for this answer too.
const control = (broker, id, operation) =>
  broker.sessions.control(id, operation, { reloading: true });

/**
 * Whether the question may come up, or leave, without another signal: shortly after a
 * launch and while its card is open. Only then does the live topic sample the screen.
 */
export async function inQuestionWindow(
  broker,
  session,
  { windowMs = QUESTION_WINDOW_MS, now = Date.now() } = {},
) {
  if (!candidate(broker, session)) return false;
  if (openCard(broker, session.id)) return true;
  const launched = await fs.stat(broker.file(session.id)).then(
    (info) => info.mtimeMs,
    () => -Infinity,
  );
  return now - launched < windowMs;
}

/** Publishes the open question as a card of session `sessionId`, or expires the card. */
export async function refreshModelQuestion(broker, sessionId) {
  const session = await broker.sessions.get(sessionId);
  if (!candidate(broker, session)) return;
  await control(broker, session.id, async ({ screen }) => {
    const question = modelQuestionScreen(await screen());
    const previous = openCard(broker, session.id);
    const launchIdentity = question && (await broker.launchIdentity(session.id));
    const id =
      question &&
      createHash("sha256")
        .update(`codex-model-question:${session.id}:${launchIdentity}:${question.text}`)
        .digest("hex");
    if (previous?.id === id) return;
    // An answer under way ends its own card.
    if (previous?.status === "responding") return;
    if (previous) {
      broker.entries.delete(previous.id);
      broker.expired(previous, "startup");
    }
    if (!question) return;
    const entry = {
      id,
      sessionId: session.id,
      accountId: session.accountId,
      launchIdentity,
      local: true,
      presentation: "codexStartupPrompt",
      kind: "permission",
      revision: 1,
      status: "pending",
      source: session.tool,
      createdAt: new Date().toISOString(),
      subject: { dialog: question.dialog, description: question.text },
      options: OPTIONS.map((option) => ({ ...option })),
    };
    broker.entries.set(id, entry);
    broker.emit(entry, "request.created");
  });
}

/** Selects the owner's `choice`, confirms it and waits for the question to leave. */
export async function answerModelQuestion(broker, entry, choice) {
  if (!OPTIONS.some(({ id }) => id === choice)) throw problem(copy.invalid, 400);
  return control(broker, entry.sessionId, async ({ session, screen, keys }) => {
    const read = async () => {
      const question = modelQuestionScreen(await screen());
      if (
        question?.text !== entry.subject.description ||
        session.accountId !== entry.accountId ||
        broker.entries.get(entry.id) !== entry ||
        (await broker.launchIdentity(entry.sessionId)) !== entry.launchIdentity
      )
        throw problem(copy.stale, 409);
      return question;
    };
    let question = await read();
    if (question.selected !== choice) {
      await keys([choice === "existing" ? "Down" : "Up"]);
      const deadline = Date.now() + 1500;
      while ((question = await read()).selected !== choice) {
        if (Date.now() > deadline) throw problem(copy.stale, 409);
        await delay(25);
      }
    }
    // Enter takes the selected row: only after the screen shows the owner's choice.
    await keys(["Enter"]);
    const end = Date.now() + 3000;
    while (Date.now() < end) {
      await delay(25);
      if (!modelQuestionScreen(await screen())) return;
    }
    throw problem(copy.unknown, 409);
  });
}

/** Both cards read from Codex's screen; a terminal that is briefly gone changes none. */
export async function refreshCodexScreens(broker, sessionId) {
  await refreshModelQuestion(broker, sessionId).catch(() => {});
  await refreshHookBrowser(broker, sessionId).catch(() => {});
}
