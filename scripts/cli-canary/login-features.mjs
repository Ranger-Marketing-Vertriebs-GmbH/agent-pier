// The checks of single chat features, each judged by what AgentPier tells the browser and
// by the file system, never by how the model words its answer. A model that did not do
// what it was asked throws NotFollowed: that says nothing about the release.
import { execFileSync } from "node:child_process";
import { randomInt } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  openQuestions,
  writeReplies,
} from "../../server/features/clis/codex/question-reply.js";
import { answerChecks, slowly } from "./login-answer.mjs";
import { isAnswer, textOf } from "./login-chat.mjs";
import { accountId } from "./login-folder.mjs";
import { COLOURS, anyColours, coloursIn, missesOne, stripes } from "./login-image.mjs";
import { sameModel, showsChoice, tokensOf, usageProblems } from "./login-usage.mjs";
import { CannotRun, NotFollowed } from "./login-verdict.mjs";

/** The open card among `rows` with a question that offers `labels`, as the chat shows it. */
const cardWith = (rows, labels) =>
  openQuestions(rows).find(({ questions }) =>
    questions.some(({ options }) =>
      labels.every((label) => options.some((option) => option.includes(label))),
    ),
  );

/** A word nobody would write by accident. */
export const codeWord = (name) => `${name}${randomInt(1000, 10_000)}`;
const has = (rows, word) => textOf(rows).toLowerCase().includes(word.toLowerCase());
const answersWith = (word) => (rows) => has(rows.filter(isAnswer), word);
/** Whether Codex's question tool, whose message bears the id of the call, named `labels`. */
const isQuestion = (rows, labels) =>
  rows.some(
    (row) =>
      isAnswer(row) &&
      /^call_/.test(row.id) &&
      labels.every((label) => has([row], label)),
  );
const tools = (rows) => rows.filter(({ role }) => role === "tool");
const readFile = (file) => {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
};

/** The feature checks by name. `chat` is the session, `remember()` tells it the word. */
export function featureChecks({
  cli,
  chat,
  request,
  project,
  until,
  limits,
  log,
  word,
  remember,
  noticed,
  answerMs,
}) {
  const claude = cli === "claude";
  const outside = claude
    ? "Run it with the Bash tool, in the foreground."
    : 'Run it once in the shell with sandbox_permissions set to "require_escalated", so that I am asked for approval first.';
  const interrupting = answerChecks({
    ...{ cli, chat, until, limits, log, answerMs, codeWord, outside },
  });

  /** Picks another model, and another effort where the CLI asks for it, and back. */
  async function checkSwitch() {
    const before = (await chat.model()).currentModel;
    const shown = (choice, what) =>
      until(`${what} in the chat`, limits.picker, async () => {
        const { currentModel, picker } = await chat.model();
        return !picker && showsChoice(currentModel, choice) && currentModel;
      });
    const other = await chat.choose(
      (options) =>
        options.find(
          ({ label, current }) =>
            !current &&
            /\b(?:sonnet|sol|terra)\b/i.test(label) &&
            !sameModel(label, before),
        ),
      (options) => options.find(({ label }) => /^medium\b/i.test(label)),
    );
    if (!other) throw new Error("The list offers no other model.");
    log(`Chosen: ${JSON.stringify(other)}\n`);
    if (!claude && !other.effort) throw new Error("The chat offered no effort.");
    log(`Shown: ${await shown(other, "the chosen model")}\n`);
    const cheap = await chat.chooseCheap();
    if (!cheap) throw new Error("The list no longer offers the first model.");
    log(`Shown: ${await shown(cheap, "the first model")}\n`);
  }

  /** One message for which a card is expected; the card is answered with `choice`. */
  async function withCard(text, file, choice, done) {
    let asked = null;
    const turn = await chat.turn(text, {
      done,
      card: (card) => {
        if (card.kind !== "permission") return null;
        const named = JSON.stringify(card.subject ?? {}).includes(file);
        if (!named) return null;
        asked = card;
        const option = card.options.find(({ id }) => choice.includes(id));
        if (!option) throw new Error("The card lacks an option to answer with.");
        return { choice: option.id };
      },
    });
    return { ...turn, asked };
  }
  const allow = ["allow", "accept"];
  const deny = ["deny", "decline", "cancel"];

  async function checkApproval() {
    // What the command prints is not in the command: its output must come from running it.
    const command = (name, file) => `echo ${name} | tr a-z A-Z | tee ${file}`;
    const [yes, no, made] = ["kept", "refused", "made"].map(codeWord);
    const file = (name) => path.join(project, `${name}.txt`);
    const ask = (name) =>
      `Run exactly this shell command: ${command(name, `${name}.txt`)}\n${outside} ` +
      "If it is not approved, do not try again and do nothing else. Then reply with the word done.";

    const first = await withCard(ask(yes), `${yes}.txt`, allow, (rows) =>
      tools(rows).some(
        ({ text, status }) =>
          text.includes(`${yes}.txt`) &&
          text.includes(yes.toUpperCase()) &&
          status === "completed",
      ),
    );
    if (!first.asked) {
      if (claude && readFile(file(yes)) !== null)
        throw new Error("The command ran without a card.");
      throw new NotFollowed("No command that needs an approval was run.");
    }
    if (readFile(file(yes)) !== yes.toUpperCase())
      throw new Error("The allowed command did not write its file.");
    if (!first.done)
      throw new Error("The chat does not show the command with its output.");

    const changes = (rows) =>
      tools(rows).filter((row) => JSON.stringify(row).includes(`${made}.txt`));
    const edited = await withCard(
      `Create the file ${made}.txt with the single line ${made} in it. Use ` +
        `${claude ? "the Write tool" : "the apply_patch tool"}, not a shell command. Then reply with the word done.`,
      `${made}.txt`,
      allow,
      (rows) => changes(rows).some(({ fileChanges }) => fileChanges?.length),
    );
    if (readFile(file(made)) !== made) {
      if (edited.asked) throw new Error("The allowed file change did not happen.");
      throw new NotFollowed("No file was written.");
    }
    if (claude && !edited.asked) throw new Error("A file was changed without a card.");
    if (!edited.done) {
      if (
        changes(edited.rows).some(({ toolName }) => /^(?:bash|command)$/i.test(toolName))
      )
        throw new NotFollowed("The file was written by a command.");
      throw new Error("The chat does not show the file change.");
    }

    const second = await withCard(ask(no), `${no}.txt`, deny);
    if (readFile(file(no)) !== null)
      throw second.asked || claude
        ? new Error("The denied command ran.")
        : new NotFollowed("The command was run without asking.");
    if (!second.asked)
      throw new NotFollowed("No command that needs an approval was run.");
    if (textOf(tools(second.rows)).includes(no.toUpperCase()))
      throw new Error("The chat shows an output of the denied command.");
  }

  /**
   * A second message during a turn: both arrive and are answered, each once. Codex cuts
   * an answer it is writing short for the second message, so a command runs there; that
   * the cut text stays is checked after it (login-answer.mjs).
   */
  async function checkQueue() {
    const [one, two] = ["first", "second"].map(codeWord);
    const long = claude
      ? slowly(one)
      : `Run this shell command and wait for its end: sleep 20 && echo ${one}. Then reply with what it printed.`;
    const before = await chat.known();
    const receipts = [await chat.send(long)];
    let since = null;
    await until("the running turn", limits.start, async () => {
      if (await chat.ready()) return false;
      since ??= Date.now();
      // The chat's history holds a command of Codex only once it has ended.
      return claude || Date.now() - since > limits.command;
    });
    receipts.push(
      await chat.send(
        `One more thing: end with a line that holds the word I asked for before and also the word ${two}.`,
      ),
    );
    if (answersWith(one)((await chat.rows()).filter(({ id }) => !before.has(id))))
      throw new NotFollowed("The first turn was over before the second message.");
    const { rows, done } = await chat.follow(before, {
      done: (seen) => answersWith(one)(seen) && answersWith(two)(seen),
    });
    for (const receipt of receipts) {
      // "handed-off" for good: two quick messages Claude Code confirms alike. The chat
      // then goes by their rows, as the next lines do.
      const { status } = await receipt.status();
      log(`Receipt: ${status}\n`);
      if (!["accepted", "handed-off"].includes(status))
        throw new Error(`A message stayed ${status}.`);
    }
    for (const token of [one, two]) {
      const sent = rows.filter((row) => row.role === "user" && has([row], token));
      if (sent.length !== 1)
        throw new Error(`The chat shows a message ${sent.length} times.`);
    }
    const answers = rows.filter((row) => isAnswer(row) && has([row], two));
    if (new Set(answers.map(({ text }) => text)).size < answers.length)
      throw new Error("The chat shows an answer twice.");
    // Both messages arrived, each once; what is wrong now is the model's.
    if (answers.length > 1) throw new NotFollowed("The model repeated its answer.");
    if (!done) throw new NotFollowed("An answer lacks its word.");
    if (!claude) await interrupting.checkCut();
  }

  /** The running answer is in the live stream before the turn ends. */
  async function checkLive() {
    const last = codeWord("last");
    const stream = await chat.watch();
    try {
      let running = 0;
      const { done } = await chat.turn(slowly(last), {
        done: answersWith(last),
        each: (rows) => {
          if (!answersWith(last)(rows)) running = stream.replies.length;
        },
      });
      log(`Live frames: ${stream.replies.length}, ${running} while it ran\n`);
      if (!done) throw new NotFollowed("The answer lacks its last line.");
      if (!running) throw new Error("The running answer was not live in the chat.");
      const grew = stream.replies.some(
        ({ runId, length }, index) =>
          index &&
          stream.replies[index - 1].runId === runId &&
          length > stream.replies[index - 1].length,
      );
      if (!grew) throw new Error("The live answer did not grow.");
    } finally {
      stream.close();
    }
  }

  /**
   * Claude Code waits for the answer to its card. Codex asks without waiting: its question
   * is a message whose choices the chat shows as a card, and the answer is the next message.
   */
  async function checkQuestion() {
    const labels = ["amber", "cobalt", "olive"].map(codeWord);
    const chosen = labels[randomInt(labels.length)];
    const tool = claude ? "AskUserQuestion" : "request_user_input_async";
    let asked = false;
    const answered = answersWith(chosen);
    const first = await chat.turn(
      `Ask me with the ${tool} tool which of these labels I choose: ${labels.join(", ")}. ` +
        "One question, exactly these three options. Do not answer it yourself and use no other tool. " +
        `${claude ? "After" : "End your turn without waiting. After"} my answer reply with the label I chose and nothing else.`,
      {
        card: (card) => {
          if (card.kind !== "question") return null;
          const answers = {};
          for (const { id, options, allowOther } of card.questions) {
            const option = options.find(({ label }) => label.includes(chosen));
            if (option) asked = true;
            const other = options[0]?.id ?? (allowOther ? chosen : "");
            answers[id] = [option?.id ?? other];
          }
          return { answers };
        },
        done: claude ? answered : (rows) => isQuestion(rows, labels),
      },
    );
    let replied = first;
    if (!asked) {
      const called = tools(first.rows).some(({ toolName }) => toolName === tool);
      if (called) throw new Error("The question did not appear as a card.");
      if (claude || !isQuestion(first.rows, labels))
        throw new NotFollowed("The model asked no question with these options.");
      replied = await answerCard(first.rows, labels, chosen, answered);
    }
    const reply = replied.rows.filter(isAnswer).slice(-1);
    if (labels.some((label) => label !== chosen && has(reply, label)))
      throw new NotFollowed("The answer names more than the chosen label.");
    if (!has(reply, chosen))
      throw new Error("The chosen answer did not reach the agent.");
  }

  /** Answers Codex's question as its card in the chat does; the card must then be gone. */
  async function answerCard(rows, labels, chosen, done) {
    const card = cardWith(rows, labels);
    if (!card) throw new Error("The question did not appear as a card.");
    const replies = card.questions.map(({ id, title, options }) => ({
      id,
      question: title,
      answer: options.find((option) => option.includes(chosen)) ?? options[0] ?? chosen,
    }));
    const { deliveryId } = card;
    const replied = await chat.turn(writeReplies(replies), { deliveryId, done });
    if (cardWith(await chat.rows(), labels))
      throw new Error("The answered question is still open as a card.");
    return replied;
  }

  async function checkImage() {
    const colours = anyColours();
    log(`Colours: ${colours}\n`);
    const file = await chat.upload("picture.png", stripes(colours));
    const named = (rows) => coloursIn(textOf(rows.filter(isAnswer)));
    const complete = (rows) => named(rows).join().includes(colours.join());
    const { rows } = await chat.turn(
      `The attached picture shows ${colours.length} stripes. Reply with their colours from left to right and nothing else. ` +
        `Use only these names: ${Object.keys(COLOURS).join(", ")}.`,
      { files: [file], done: complete },
    );
    if (complete(rows)) return;
    // The picture arrived; the model overlooked a stripe.
    if (missesOne(named(rows), colours))
      throw new NotFollowed("The answer lacks a stripe of the picture.");
    throw new Error("The answer does not name what the picture shows.");
  }

  async function checkSubagent() {
    const secret = codeWord("nested");
    const name = `${codeWord("note")}.txt`;
    fs.writeFileSync(path.join(project, name), `${secret}\n`);
    const states = new Set();
    let agents = [];
    const old = new Set(
      ((await chat.snapshot().catch(() => null))?.observability?.subagents ?? []).map(
        ({ id }) => id,
      ),
    );
    const look = async () => {
      const all = (await chat.snapshot()).observability?.subagents ?? [];
      agents = all.filter(({ id }) => !old.has(id));
      for (const { status } of agents) states.add(status);
    };
    const how = claude ? "the Agent tool" : "the spawn_agent tool, and wait for it";
    const { rows, done } = await chat.turn(
      `Start exactly one subagent with ${how}. Its task: read the file ${name} in the current folder and reply with the word in it. ` +
        "Do not read the file yourself. When the subagent has answered, reply with that word only.",
      {
        done: (seen) =>
          answersWith(secret)(seen) && agents.some(({ status }) => status !== "running"),
        each: look,
        limit: limits.subagent,
      },
    );
    await look();
    log(`Subagents: ${JSON.stringify(agents)}; states seen: ${[...states]}\n`);
    if (!agents.length) {
      if (
        tools(rows).some(({ toolName }) => /^(?:agent|task|spawn_agent)$/i.test(toolName))
      )
        throw new Error("The task list does not show the subagent.");
      throw new NotFollowed("The model started no subagent.");
    }
    if (!agents.some(({ status }) => status === "completed"))
      throw new Error(`The subagent ended as ${agents[0].status}.`);
    if (!states.has("running"))
      throw new Error("The task list never showed the subagent at work.");
    if (!done) throw new NotFollowed("The result of the subagent was not repeated.");
  }

  /** Text enough that a summary of it is shorter. */
  const filler = (count) =>
    Array.from(
      { length: count },
      (_, i) => `item ${i} weighs ${(i * 37) % 101} grams`,
    ).join("\n");
  let modelId = null;
  const numbers = async () => {
    const { observability } = await chat.snapshot();
    modelId = observability?.context?.modelId ?? modelId;
    return observability;
  };

  /** The token numbers after an answer, and how they go on with the next one. */
  async function checkUsage() {
    await remember();
    const judged = async (what) => {
      const seen = await numbers();
      log(`Usage ${what}: ${JSON.stringify(seen)}\n`);
      const problems = usageProblems(seen);
      const { currentModel } = await chat.model();
      log(`The model control: ${currentModel}\n`);
      if (!sameModel(currentModel, seen.context.modelId)) problems.push("another model");
      if (problems.length) throw new Error(`The usage shows: ${problems.join(", ")}.`);
      return seen;
    };
    const first = await judged("before");
    await chat.turn(
      `Here is a list, for later: ${filler(150)}. Reply with the word noted.`,
    );
    const second = await judged("after");
    if (!(second.context.usedTokens > first.context.usedTokens))
      throw new Error("The context did not grow with the next answer.");
    if (!(tokensOf(second.totals) > tokensOf(first.totals)))
      throw new Error("The token count did not grow with the next answer.");
  }

  async function checkCompact() {
    await remember();
    // Codex keeps what the user wrote; what a command printed is summarized.
    fs.writeFileSync(path.join(project, "list.txt"), `${filler(900)}\n`);
    await chat.turn(
      "Run the shell command: cat list.txt. Then reply with the word noted.",
      {
        card: ({ options }) => ({
          choice: options.find(({ id }) => allow.includes(id)).id,
        }),
      },
    );
    const before = (await numbers()).context;
    const receipt = await chat.send("/compact");
    const compacted = await until(
      "the compacted conversation",
      limits.compact,
      async () => {
        for (const { text, status } of (await chat.rows()).slice(-3))
          if (status === "failed") throw new Error(`The compaction failed: ${text}`);
        const { context } = await numbers();
        // Claude Code counts again with the next answer; Codex estimates at once, often
        // more than there is.
        return context.observedAt !== before.observedAt && context;
      },
    );
    log(
      `Compacted: ${JSON.stringify(compacted)}; ${JSON.stringify(await receipt.status())}\n`,
    );
    await until("the end of the compaction", limits.compact, chat.ready);
    const { done } = await chat.turn(
      "Which code word did I tell you? Reply with the code word only.",
      { done: answersWith(word) },
    );
    if (!done) throw new Error("The code word is lost after the compaction.");
    const { context } = await numbers();
    log(`Context: ${before.usedTokens} before, ${context.usedTokens} after\n`);
    if (!(context.usedTokens > 0 && context.usedTokens < before.usedTokens))
      throw new Error("The context is not smaller after the compaction.");
  }

  /** One stage in a repository of its own, run without a terminal. */
  async function checkPipeline() {
    const repository = path.join(path.dirname(project), codeWord("pipeline"));
    fs.mkdirSync(repository);
    const git = (...args) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Login check",
          "-c",
          "user.email=check@example.invalid",
          ...args,
        ],
        {
          cwd: repository,
          stdio: "pipe",
          env: { PATH: process.env.PATH, HOME: project, GIT_CONFIG_NOSYSTEM: "1" },
        },
      );
    git("init", "-q", "-b", "main");
    git("-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "start");
    if (!claude && !modelId) {
      await remember();
      await numbers();
    }
    const model = claude ? "haiku" : modelId;
    const made = codeWord("stage");
    const { profile } = await request("POST", "/api/pipeline-profiles", {
      name: made,
      enabled: true,
      config: {
        accountId: accountId(cli),
        cliTool: cli,
        models: { available: [model], default: model },
        prompts: { role: "", kickoff: "Complete the task.", params: [] },
        permissions: { mode: claude ? "default" : "never" },
        run: { autonomous: true },
      },
    });
    const { pipeline } = await request("POST", "/api/pipelines", {
      name: made,
      graph: {
        entry: "work",
        nodes: [{ id: "work", kind: "profile", profileId: profile.id }],
        edges: [],
      },
    });
    const { run } = await request("POST", "/api/pipeline-runs", {
      pipelineId: pipeline.id,
      cwd: repository,
      task: `Create the file ${made}.txt with the single line ${made} in it. Nothing else.`,
    });
    const over = await until("the end of the pipeline run", limits.pipeline, async () => {
      const now = (await request("GET", `/api/pipeline-runs/${run.id}`)).run;
      return now.status !== "running" && now;
    });
    log(`Pipeline run: ${JSON.stringify(over)}\n`);
    const [node] = over.nodes;
    if (node.failReason === "usage-limit-exceeded") {
      // It goes on by itself at the reset.
      noticed(Boolean(over.usageResumeAt));
      throw new CannotRun("plan-limit");
    }
    if (over.status !== "completed")
      throw new Error(`The pipeline run is ${over.status}.`);
    if (!node.verdict?.summary) throw new Error("The run has no readable result.");
    const { diff } = await request("GET", `/api/pipeline-runs/${run.id}/nodes/work/diff`);
    if (!(over.usage?.totalTokens > 0)) throw new Error("The run shows no token usage.");
    if (!diff?.includes(`+${made}`))
      throw new NotFollowed("The stage made another change.");
  }

  return {
    switch: checkSwitch,
    approval: checkApproval,
    queue: checkQueue,
    stop: interrupting.checkStop,
    live: checkLive,
    question: checkQuestion,
    image: checkImage,
    subagent: checkSubagent,
    usage: checkUsage,
    compact: checkCompact,
    pipeline: checkPipeline,
  };
}
