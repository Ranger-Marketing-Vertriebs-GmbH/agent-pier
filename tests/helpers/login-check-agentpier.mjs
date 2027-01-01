// Stands in for the temporary AgentPier of the login check, with a model that does what
// it is asked: the routes the check uses, one chat, cards, files in a real folder.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { readReplies } from "../../server/features/clis/codex/question-reply.js";

const colours = {
  "220,0,0": "red",
  "0,150,0": "green",
  "0,0,230": "blue",
  "255,225,0": "yellow",
  "140,0,180": "purple",
};
/** The colours along the first row of a PNG without a row filter. */
function coloursOf(png) {
  const width = png.readUInt32BE(16);
  const start = png.indexOf("IDAT");
  const length = png.readUInt32BE(start - 4);
  const pixels = inflateSync(png.subarray(start + 4, start + 4 + length));
  const seen = [];
  for (let x = 0; x < width; x++) {
    const name = colours[[...pixels.subarray(1 + x * 3, 4 + x * 3)].join()];
    if (seen.at(-1) !== name) seen.push(name);
  }
  return seen;
}

/**
 * `change` maps "METHOD /route" (without the session) to a function of the healthy
 * answer, how often it was asked and the body. `acts` maps what the model is asked for
 * ("run", "create", "question", "image", ...) to one of the healthy act, how often it was
 * asked and the chat `{ say, tool, card, ... }`.
 */
export function agentPier(cli, { change = {}, acts = {}, project = "/work" } = {}) {
  const claude = cli === "claude";
  const asked = [];
  const acted = [];
  const uploads = new Map();
  const listeners = new Set();
  const names = claude
    ? ["Opus 5.6", "Sonnet 5.6", "Haiku 5.5"]
    : ["GPT-6.2 Sol", "GPT-6 Luna"];
  const levels = ["Low", "Medium", "High"];
  const ids = { "Haiku 5.5": "claude-haiku-5-5", "GPT-6 Luna": "gpt-6-luna" };
  let count = 0;
  let sessions = 0;
  let chat;
  const begin = () => {
    sessions++;
    chat = {
      rows: [],
      cards: [],
      agents: [],
      // Steps of a turn under way: each look at the activity takes one.
      steps: [],
      queued: [],
      // The text of the answer being written, or null.
      writing: null,
      word: null,
      pending: null,
      used: null,
      totals: 0,
      seen: 0,
      model: claude ? "Haiku 5.5" : "GPT-6.2 Sol medium",
      picker: null,
    };
  };
  begin();
  const row = (fields) => chat.rows.push({ id: `m${++count}`, ...fields });
  const say = (text, fields) => {
    row({ role: "assistant", text, ...fields });
    chat.used = (chat.used ?? 10_000) + 500 + text.length;
    chat.totals += chat.used;
    chat.seen++;
  };
  const tool = (toolName, text, fields = {}) =>
    row({ role: "tool", toolName, text, status: "completed", ...fields });
  const card = (fields, answer) =>
    chat.cards.push({
      id: `c${++count}`,
      revision: 1,
      status: "pending",
      ...fields,
      answer,
    });
  const allowed = claude ? "allow" : "accept";
  const options = [allowed, claude ? "deny" : "cancel"].map((id) => ({ id }));
  const shell = (command) => execFileSync("/bin/sh", ["-c", command], { cwd: project });
  const commandTool = claude ? "Bash" : "Command";
  const permission = (subject, answer) =>
    card({ kind: "permission", subject, options }, (body) =>
      answer(body.choice === allowed),
    );

  const run = (command) =>
    permission({ command }, (yes) => {
      if (yes) tool(commandTool, `${command}\n\n${shell(command)}`);
      else tool(commandTool, `${command}\n\nPermission denied`, { status: "failed" });
      say("done");
    });
  const create = (name, line) => {
    const file = path.join(project, name);
    const write = () => {
      fs.writeFileSync(file, `${line}\n`);
      tool(claude ? "Write" : "File change", `${file}\n\n${line}\n`, {
        fileChanges: [{ path: file, operation: "create" }],
      });
      say("done");
    };
    if (claude) permission({ path: file }, (yes) => (yes ? write() : say("done")));
    else write();
  };
  const write = (last) => {
    const text = `${"one\ntwo\n".repeat(80)}${last}`;
    const runId = `r${++count}`;
    chat.writing = "";
    for (const length of [5, 50, 500])
      chat.steps.push(() => {
        const from = chat.writing.length;
        chat.writing = text.slice(0, length);
        for (const listener of listeners)
          listener({ type: "stream", runId, from, text: chat.writing.slice(from) });
      });
    chat.steps.push(() => {
      chat.writing = null;
      say(text);
    });
  };
  const busy = () => chat.steps.length + chat.cards.length > 0;
  /** The turn ends where it is; the text written so far stays. */
  const cut = () => {
    chat.steps = [];
    chat.cards = [];
    if (chat.writing) row({ role: "assistant", text: chat.writing });
    chat.writing = null;
  };
  const question = (labels) => {
    if (!claude)
      return say(`Which?\n- ${labels.join("\n- ")}`, {
        id: `call_${++count}`,
        questions: [{ title: "Which?", options: labels }],
        questionDeliveryId: `d${count}`,
      });
    card(
      {
        kind: "question",
        questions: [{ id: "q0", options: labels.map((label) => ({ id: label, label })) }],
      },
      ({ answers }) => {
        tool("AskUserQuestion", "{}");
        say(answers.q0[0]);
      },
    );
  };
  const subagent = (name) => {
    const agent = { id: `g${++count}`, status: "running" };
    chat.agents.push(agent);
    tool(claude ? "Agent" : "Command", "{}");
    chat.steps.push(
      () => {},
      () => {},
      () => {
        agent.status = "completed";
        say(fs.readFileSync(path.join(project, name), "utf8").trim());
      },
    );
  };
  const healthy = {
    tell: (word) => say((chat.word = word)),
    recall: () => say(chat.word ?? "I do not know."),
    run,
    create,
    write,
    sleep: (word) => {
      tool("Command", "sleep", { status: "running" });
      chat.steps.push(
        () => {},
        () => {},
        () => {},
        () => say(word),
      );
    },
    also: (word) => say(word),
    word: (word) => say(word),
    question,
    image: (file, edit = (seen) => seen) =>
      say(edit(coloursOf(uploads.get(file))).join(", ")),
    subagent,
    list: () => {
      chat.used = (chat.used ?? 10_000) + 9_000;
      say("noted");
    },
    compact: () => {
      chat.used = null;
      chat.seen++;
    },
    echo: (text) => say(text),
  };
  const wishes = [
    [/The code word is (harbor\d+)/, "tell"],
    [/Which code word/, "recall"],
    [/exactly this shell command: (.+)/, "run"],
    [/Create the file (\S+) with the single line (\S+)/, "create"],
    [/Then write (\S+) as the last line/, "write"],
    [/sleep 20 && echo (\w+)/, "sleep"],
    [/also the word (\w+)/, "also"],
    [/which of these labels I choose: (\w+), (\w+), (\w+)/, "question"],
    [/The attached picture shows[^]*\n(\S+)$/, "image"],
    [/read the file (\S+) in/, "subagent"],
    [/Here is a list|cat list\.txt/, "list"],
    [/^\/compact$/, "compact"],
    [/Reply with the word (\w+) and nothing else/, "word"],
    [/^(.*)$/, "echo"],
  ];
  function act(text) {
    const replies = readReplies(text);
    if (replies) return say(replies.map(({ answer }) => answer).join("\n"));
    const [pattern, name] = wishes.find(([pattern]) => pattern.test(text));
    const found = pattern.exec(text).slice(1);
    acted.push(name);
    const normal = (...more) =>
      name === "question" ? healthy.question(found) : healthy[name](...found, ...more);
    const times = acted.filter((entry) => entry === name).length;
    if (!acts[name]) return normal();
    return acts[name](normal, times, { say, tool, card, row, chat, found, project });
  }
  const step = () => {
    if (chat.steps.length) chat.steps.shift()();
    else if (chat.queued.length) {
      const text = chat.queued.shift();
      row({ role: "user", text });
      act(text);
    } else return false;
    return true;
  };
  const menu = (kind, labels, current) => ({
    token: `t${++count}`,
    kind,
    selected: "0",
    options: labels.map((label, index) => ({
      id: String(index),
      label,
      current: current.startsWith(label),
    })),
  });
  const context = () => ({
    usedTokens: chat.used,
    limitTokens: 200_000,
    remainingPercent: chat.used === null ? null : 90,
    modelId: ids[names.find((name) => chat.model.startsWith(name))] ?? "other",
    observedAt: chat.seen,
  });
  const limits = [
    {
      ...{ id: claude ? "week" : "codex:10080", kind: "week", model: null },
      ...{ windowMinutes: 10_080, usedPercent: 5, resetsAt: null },
    },
  ];
  const pipeline = {
    status: "completed",
    nodes: [{ id: "work", verdict: { summary: "done" } }],
    usage: { totalTokens: 1200 },
  };
  let task = "";
  const routes = {
    "GET auth-status": () => ({ state: "authenticated" }),
    "POST limits/refresh": () => ({}),
    "GET limits": () => ({
      refreshing: false,
      accounts: [{ id: `login-check-${cli}`, state: "ok", limits }],
    }),
    "POST sessions": () => {
      begin();
      return { id: "s", accountId: "a", tool: cli, attachments: claude };
    },
    "GET requests": () => ({ requests: chat.cards }),
    "POST answer": (body, id) => {
      const index = chat.cards.findIndex((entry) => entry.id === id);
      const [open] = chat.cards.splice(index, 1);
      open?.answer?.(body);
      return {};
    },
    "GET reload": () => ({
      state: "completed",
      activity: { state: !chat.cards.length && step() ? "working" : "idle" },
    }),
    "POST reload": () => ({}),
    "POST stop": () => ({}),
    "GET screen": () => ({ text: "" }),
    "GET models": () => ({ currentModel: chat.model, picker: chat.picker }),
    "POST models/open": () => ({
      picker: (chat.picker = menu("model", names, chat.model)),
    }),
    "POST models/select": ({ optionId }) => {
      if (chat.picker.kind === "effort") {
        chat.model = `${chat.pending} ${levels[optionId].toLowerCase()}`;
        chat.picker = null;
      } else if (claude) {
        chat.model = names[optionId];
        chat.picker = null;
      } else {
        chat.pending = names[optionId];
        chat.picker = menu("effort", levels, "Low");
      }
      return { picker: chat.picker };
    },
    "POST models/cancel": () => ({ picker: (chat.picker = null) }),
    "POST input": ({ text }) => {
      // Codex cuts its text short for a message, but not a command it runs.
      if (!claude && chat.writing !== null) cut();
      if (busy()) chat.queued.push(text);
      else {
        row({ role: "user", text });
        act(text);
      }
      return { status: "handed-off" };
    },
    "POST answer/stop": () => {
      if (!busy()) return { stopped: false };
      cut();
      row({ role: "note", notice: "stopped", by: "owner", text: "" });
      return { stopped: true };
    },
    "GET input": () => ({ status: "accepted" }),
    "POST upload": (body) => {
      const file = `/uploads/${++count}.png`;
      uploads.set(file, Buffer.isBuffer(body) ? body : Buffer.from(body.data, "base64"));
      return { path: file };
    },
    "GET chat": () => ({
      messages: [...chat.rows],
      answer: busy() ? { turn: "t", stopping: false } : null,
      observability: {
        context: context(),
        totals: { totalTokens: chat.totals },
        subagents: structuredClone(chat.agents),
      },
    }),
    "POST pipeline-profiles": () => ({ profile: { id: "p" } }),
    "POST pipelines": () => ({ pipeline: { id: "l" } }),
    "POST pipeline-runs": (body) => {
      task = body.task;
      return { run: { id: "r" } };
    },
    "GET run": () => ({ run: structuredClone(pipeline) }),
    "GET diff": () => ({ diff: `+${task.match(/single line (\S+)/)[1]}` }),
  };
  const nameOf = (method, route) =>
    `${method} ${route
      .replace(/^\/api\/(?:accounts\/login-check-\w+\/|accounts\/|sessions\/s\/|)/, "")
      .replace(/^requests\/.*/, "answer")
      .replace(/^input\/.*/, "input")
      .replace(/^chat\/attachments.*/, "upload")
      .replace(/^pipeline-runs\/r.*diff$/, "diff")
      .replace(/^pipeline-runs\/r$/, "run")}`;
  const request = async (method, route, body) => {
    const name = nameOf(method, route);
    asked.push(name);
    const answer = () => routes[name](body, route.split("/").at(-2));
    const times = asked.filter((entry) => entry === name).length;
    return change[name] ? change[name](answer, times, body) : answer();
  };
  return {
    request,
    /** The live stream of the chat; the limit warnings on the screen are in `warnings`. */
    live: async (route, onFrame) => {
      onFrame({
        type: "sync",
        data: { nativeInput: { warnings: change.warnings ?? [] } },
      });
      listeners.add(onFrame);
      return () => listeners.delete(onFrame);
    },
    /** What the CLI itself says about the limits above. */
    rawLimits: async () =>
      claude
        ? "Current week (all models): 5% used"
        : {
            rateLimits: {
              primary: { usedPercent: 5, windowDurationMins: 10_080, resetsAt: null },
            },
          },
    asked,
    count: (name) => asked.filter((entry) => entry === name).length,
    acted: (name) => acted.filter((entry) => entry === name).length,
    sessions: () => sessions - 1,
  };
}
