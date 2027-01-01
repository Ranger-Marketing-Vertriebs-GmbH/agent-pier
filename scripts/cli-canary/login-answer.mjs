// The checks that interrupt a running answer: Stop, and for Codex a message sent while it
// writes. Both must leave the text the chat already showed.
import { isAnswer, textOf } from "./login-chat.mjs";
import { NotFollowed } from "./login-verdict.mjs";

// So much of the answer must be there before it is interrupted.
const ENOUGH = 150;
const flat = (text) =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
/** Asks for an answer that takes a while. */
export const slowly = (last, count = 150) =>
  `Write the numbers from 1 to ${count} as words, one per line, without using any tool. Then write ${last} as the last line.`;
const has = (rows, word) => textOf(rows).toLowerCase().includes(word.toLowerCase());
const isNote = ({ notice }) => notice === "stopped";
const reply = (word) => `Reply with the word ${word} and nothing else.`;

export function answerChecks({
  cli,
  chat,
  until,
  limits,
  log,
  answerMs,
  codeWord,
  outside,
}) {
  const claude = cli === "claude";

  const since = async (before) => (await chat.rows()).filter(({ id }) => !before.has(id));

  /** Sends a request for a long answer; resolves what the chat showed of it live. */
  async function writing(last) {
    const before = await chat.known();
    const stream = await chat.watch();
    try {
      // Codex's small models refuse a longer list, Claude Code's are done with a short one.
      await chat.send(slowly(last, claude ? 600 : 150));
      return await until("the running answer", answerMs, async () => {
        const [text = ""] = [...stream.texts.values()].slice(-1);
        if (text.length >= ENOUGH) return text;
        if ((await chat.ready()) && (await since(before)).some(isAnswer))
          throw new NotFollowed("The answer was over before it could be interrupted.");
        return false;
      });
    } finally {
      stream.close();
    }
  }
  /** The one answer among `rows` that holds the text `shown` live. */
  function assertKept(rows, shown) {
    const kept = rows.filter(
      (row) => isAnswer(row) && flat(row.text).includes(flat(shown)),
    );
    log(`Shown live: ${shown.length} characters; kept in ${kept.length} rows\n`);
    if (!kept.length) throw new Error("The text written so far is gone.");
    if (kept.length > 1) throw new Error("The chat shows the text written so far twice.");
  }

  /** Stops the running answer; the chat then says so, once, and the CLI waits. */
  async function stopAnswer(before, last) {
    const stopped = await chat.stopAnswer();
    log(`Stopped: ${stopped}\n`);
    if (!stopped) {
      if (has((await since(before)).filter(isAnswer), last))
        throw new NotFollowed("The answer was over before the stop.");
      throw new Error("The running answer was not stopped.");
    }
    const rows = await until("the note of the stop", limits.start, async () => {
      const seen = await since(before);
      return seen.some(isNote) && seen;
    });
    const notes = rows.filter(isNote);
    if (notes.length !== 1 || notes[0].by !== "owner")
      throw new Error("The note does not say once that the owner stopped it.");
    return rows;
  }

  async function checkStop() {
    const [one, two, three, four] = ["last", "next", "late", "behind"].map(codeWord);
    let before = await chat.known();
    const shown = await writing(one);
    const rows = await stopAnswer(before, one);
    await until("the end of the stopped turn", limits.start, chat.ready);
    assertKept(rows, shown);
    if (has(rows.filter(isAnswer), one)) throw new Error("The answer went on.");
    const next = await chat.turn(reply(two), {
      done: (seen) => has(seen.filter(isAnswer), two),
    });
    if (!next.done) throw new NotFollowed("The answer after the stop lacks its word.");

    // A message that waits: Claude Code holds it until the answer is over. Codex takes
    // one into the answer, even while a command runs; behind a card it waits.
    before = await chat.known();
    if (claude) await writing(three);
    else {
      await chat.send(
        `Run exactly this shell command: echo ${three} | tee ${three}.txt\n${outside} Then reply with what it printed.`,
      );
      await until("the card of the command", answerMs, async () => {
        const idle = (await chat.activity()).state === "idle";
        const over = idle && (await since(before)).some(isAnswer);
        // Asked last: the card may come at any moment.
        if ((await chat.requests()).length) return true;
        if (over) throw new NotFollowed("No command that needs an approval was run.");
        return false;
      });
    }
    const receipt = await chat.send(reply(four));
    await stopAnswer(before, three);
    const { rows: seen, done } = await chat.follow(before, {
      done: (all) => has(all.filter(isAnswer), four),
    });
    const { status } = await receipt.status();
    log(`Receipt: ${status}\n`);
    if (!["accepted", "handed-off"].includes(status))
      throw new Error(`The waiting message stayed ${status}.`);
    const sent = seen.filter((row) => row.role === "user" && has([row], four));
    if (sent.length !== 1)
      throw new Error(`The chat shows the waiting message ${sent.length} times.`);
    if (seen.indexOf(sent[0]) < seen.findIndex(isNote))
      throw new NotFollowed("The CLI took the message before the stop.");
    const answers = seen.filter((row) => isAnswer(row) && has([row], four));
    if (answers.length > 1) throw new Error("The waiting message was answered twice.");
    if (!done) throw new NotFollowed("The answer to the waiting message lacks its word.");
  }

  /** Codex cuts its text short for a new message and records none of it. */
  async function checkCut() {
    const [one, two] = ["cut", "instead"].map(codeWord);
    const before = await chat.known();
    const shown = await writing(one);
    await chat.send(`Do not go on with the list. ${reply(two)}`);
    const { rows, done } = await chat.follow(before, {
      done: (all) => has(all.filter(isAnswer), two),
    });
    const sent = rows.filter((row) => row.role === "user" && has([row], two));
    if (sent.length !== 1)
      throw new Error(`The chat shows the second message ${sent.length} times.`);
    const first = rows.slice(0, rows.indexOf(sent[0]));
    if (has(first.filter(isAnswer), one))
      throw new NotFollowed("The answer was over before the second message.");
    assertKept(first, shown);
    if (rows.some(isNote)) throw new Error("The chat calls the answer stopped.");
    if (!done) throw new NotFollowed("The second answer lacks its word.");
  }

  return { checkStop, checkCut };
}
