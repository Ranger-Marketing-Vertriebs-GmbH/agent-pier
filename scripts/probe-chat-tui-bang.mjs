// What a chat message that starts with "!" (Claude Code bash mode) does on its way
// through AgentPier: the receipt, the terminal, the transcript, the chat rows and the
// busy/idle reading, for each step below. Runs a real Claude Code in the application
// fixture (isolated HOME and data directory, private tmux socket) against the loopback
// probe provider; it needs no credentials. See docs/direct-chat-tui-validation.md.
//
//   node scripts/probe-chat-tui-bang.mjs [--only name,name] [--width columns]
//     [--no-requests] [--record]
//
// --no-requests starts Claude without the request broker and so without the bridge
// mod; --record prints the receipts and chat rows for a regression fixture.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { applicationFixture } from "../tests/helpers/application.js";
import { createProbeProvider } from "./probe-chat-tui-provider.mjs";
import * as claude from "./probe-claude-startup.mjs";
import { waitFor, waitForProbeBinding } from "./probe-chat-tui-utils.mjs";
import { chatInputSnapshot } from "../server/features/sessions/session-chat-input.js";
import { claudeComposerState } from "../server/features/sessions/claude-composer.js";

const execute = promisify(execFile);
const options = process.argv.slice(2);
const only = options.includes("--only")
  ? options[options.indexOf("--only") + 1].split(",")
  : null;
const width = options.includes("--width")
  ? Number(options[options.indexOf("--width") + 1])
  : 120;
const long =
  "! AP_BANG_HOME=/tmp/ap-bang-probe/profiles/0000/codex /bin/echo AP_BANG_LONG " +
  "login -c key=value --first-option=alpha --second-option=beta " +
  "--third-option=gamma /a/rather/long/path/that/keeps/going/and/going/until/the/line " +
  "/wraps/in/the/terminal/more/than/once/bin/codex AP_BANG_LONG_END";
const steps = [
  { name: "tight", text: "!echo AP_BANG_TIGHT" },
  { name: "spaced", text: "! echo AP_BANG_SPACED" },
  { name: "plain", text: "AP_PROBE_PLAIN", waitMs: 4000 },
  { name: "long", text: long },
  { name: "silent", text: "! true" },
  { name: "failing", text: "! ls /nonexistent-ap-bang-folder" },
  { name: "stderr", text: "! echo AP_BANG_OUT; echo AP_BANG_ERR >&2; exit 3" },
  {
    name: "running",
    text: "! sleep 20; echo AP_BANG_SLEPT",
    waitMs: 3000,
    then: [
      { name: "during-plain", text: "AP_PROBE_DURING", waitMs: 5000 },
      { name: "during-bang", text: "! echo AP_BANG_DURING", waitMs: 22000 },
    ],
  },
  {
    name: "turn",
    text: "AP_PROBE_HOLD",
    waitMs: 2500,
    then: [{ name: "bang-in-turn", text: "! echo AP_BANG_IN_TURN", waitMs: 12000 }],
  },
  { name: "interactive", text: "! read AP_BANG_ANSWER; echo got", waitMs: 6000 },
  {
    name: "progress",
    text: "! echo AP_BANG_URL_LINE; sleep 12; echo AP_BANG_DONE",
    waitMs: 5000,
    then: [{ name: "wait", waitMs: 10000 }],
  },
  {
    name: "interrupt",
    text: "! sleep 30; echo AP_BANG_NEVER",
    waitMs: 4000,
    then: [
      { name: "escape", keys: ["Escape"], waitMs: 4000 },
      { name: "plain-after-escape", text: "AP_PROBE_AFTER_ESCAPE", waitMs: 5000 },
    ],
  },
  {
    name: "mode-empty",
    pre: ["!"],
    text: "AP_PROBE_MODE_EMPTY",
    waitMs: 5000,
  },
  {
    name: "mode-draft",
    pre: ["!", "l", "s"],
    text: "AP_PROBE_MODE_DRAFT",
    waitMs: 5000,
  },
  {
    name: "mode-bang",
    pre: ["!", "l", "s"],
    text: "! echo AP_BANG_OVER_DRAFT",
    waitMs: 5000,
  },
  {
    name: "background",
    text: "! sleep 8; echo AP_BANG_BACKGROUND",
    waitMs: 3000,
    then: [{ name: "ctrl-b", keys: ["C-b"], waitMs: 12000 }],
  },
  { name: "after", text: "! echo AP_BANG_AFTER", waitMs: 4000 },
];

const cleanup = [];
try {
  const fixture = await applicationFixture({ after: (fn) => cleanup.push(fn) });
  await run(fixture);
} finally {
  for (const dispose of cleanup.reverse()) await dispose();
}

async function run(fixture) {
  const provider = await createProbeProvider();
  cleanup.push(() => provider.close());
  const manager = fixture.application.sessions;
  const binary = (await execute("/usr/bin/which", ["claude"])).stdout.trim();
  // The chat reads history from the account profile, so Claude runs on it.
  const account = fixture.application.accounts.create({
    name: "Bang probe",
    tool: "claude",
  });
  const configDir = fixture.application.accounts.environment(
    account.id,
  ).CLAUDE_CONFIG_DIR;
  const env = {
    HOME: fixture.home,
    PATH: process.env.PATH,
    TERM: "xterm-256color",
    LANG: "en_US.UTF-8",
    COLORTERM: "truecolor",
    CLAUDE_CONFIG_DIR: configDir,
    CLAUDE_SECURESTORAGE_CONFIG_DIR: configDir,
    XDG_CONFIG_HOME: path.join(fixture.home, "config"),
    XDG_DATA_HOME: path.join(fixture.home, "data"),
    XDG_CACHE_HOME: path.join(fixture.home, "cache"),
    ANTHROPIC_API_KEY: "synthetic-probe-key",
    ANTHROPIC_BASE_URL: provider.url,
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  for (const key of [
    "CLAUDE_CONFIG_DIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
  ])
    await fs.mkdir(env[key], { recursive: true });
  await claude.seedClaudeProfile(configDir, []);
  const project = path.join(fixture.home, "project");
  await fs.mkdir(project);
  const version = (
    await execute(binary, ["--version"], { env, cwd: project })
  ).stdout.trim();
  if (os.platform() === "darwin") {
    const probeBin = path.join(fixture.root, "probe-bin");
    await fs.mkdir(probeBin);
    const probePs = path.join(probeBin, "ps");
    await fs.copyFile("/bin/ps", probePs);
    await fs.chmod(probePs, 0o755);
    await execute("/usr/bin/codesign", ["--force", "--sign", "-", probePs]);
    env.PATH = `${probeBin}${path.delimiter}${env.PATH}`;
  }
  const sessionId = randomUUID();
  const args = ["--model", "claude-sonnet-4-6"];
  let launch = await fixture.application.bindings.prepare({
    id: sessionId,
    account,
    cwd: project,
    launch: { command: binary, args, env, cliVersion: version.split(" ")[0] },
  });
  if (!options.includes("--no-requests"))
    launch = await fixture.application.requests.prepare({
      id: sessionId,
      account,
      cwd: project,
      launch,
    });
  const isolated = [
    "-i",
    ...Object.entries(launch.env).map(([key, value]) => `${key}=${value}`),
    launch.command,
    ...launch.args,
  ];
  const darwin = os.platform() === "darwin";
  const sandbox = `(version 1)(allow default)(deny process-exec (literal "/usr/bin/security"))(deny file-read* (subpath ${JSON.stringify(path.join(os.homedir(), "Library/Keychains"))}) (subpath ${JSON.stringify(path.join(os.homedir(), ".claude"))}) (literal ${JSON.stringify(path.join(os.homedir(), ".claude.json"))}))`;
  const session = await manager.create({
    id: sessionId,
    name: "Bang probe",
    tool: "claude",
    accountId: account.id,
    cwd: project,
    command: darwin ? "/usr/bin/sandbox-exec" : "/usr/bin/env",
    args: darwin ? ["-p", sandbox, "/usr/bin/env", ...isolated] : isolated,
    env: {},
    nativeRequests: launch.nativeRequests,
    nativeBinding: launch.nativeBinding,
  });
  const target = `${manager.target(session.id)}:0.0`;
  if (width !== 120)
    await manager.tmux([
      "resize-window",
      "-t",
      `${manager.target(session.id)}:0`,
      "-x",
      String(width),
      "-y",
      "35",
    ]);
  const scrub = (value) =>
    String(value)
      .replaceAll(`/private${fixture.root}`, "<root>")
      .replaceAll(fixture.root, "<root>")
      .replaceAll(`/private${fixture.home}`, "<home>")
      .replaceAll(fixture.home, "<home>")
      .replaceAll(os.homedir(), "<user-home>")
      .replaceAll(os.userInfo().username, "<user>");
  const capture = () => manager.tmux(["capture-pane", "-p", "-t", target]);
  const keys = (...names) => manager.tmux(["send-keys", "-t", target, ...names]);
  await claude.prepareClaude({ fixture, session, capture, keys, options: [], waitFor });
  await waitForProbeBinding({ fixture, session, tool: "claude", capture, env });
  const out = (label, value) =>
    console.log(
      `\n=== ${label} ===\n${typeof value === "string" ? scrub(value) : scrub(JSON.stringify(value, null, 1))}`,
    );
  out("version", { version, width, requests: !options.includes("--no-requests") });

  const scope = JSON.stringify([
    session.id,
    session.accountId,
    session.tool,
    session.createdAt || null,
  ]);
  const transcriptLines = async () => {
    const found = [];
    const walk = async (dir) => {
      for (const entry of await fs
        .readdir(dir, { withFileTypes: true })
        .catch(() => [])) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.name.endsWith(".jsonl"))
          found.push(...(await fs.readFile(full, "utf8")).split("\n").filter(Boolean));
      }
    };
    await walk(path.join(configDir, "projects"));
    return found;
  };
  const brief = (line) => {
    try {
      const record = JSON.parse(line);
      const content = record.message?.content ?? record.content;
      return {
        type: record.type,
        subtype: record.subtype,
        isMeta: record.isMeta,
        operation: record.operation,
        timestamp: record.timestamp,
        content:
          typeof content === "string"
            ? content.slice(0, 600)
            : JSON.stringify(content)?.slice(0, 600),
      };
    } catch {
      return line.slice(0, 200);
    }
  };
  const chat = async () => {
    const result = await fixture.request(`/api/sessions/${session.id}/chat`);
    const body = await result.json();
    out("chat: tasks and shells", {
      availability: body.availability,
      tasks: body.tasks,
      shells: body.observability?.shells,
    });
    return (body.messages || body.page?.messages || []).map((message) => ({
      id: String(message.id).slice(0, 8),
      role: message.role,
      kind: message.kind,
      tool: message.tool?.name ?? message.toolName,
      shellOutput: message.shellOutput ?? message.tool?.shellOutput,
      at: message.timestamp ?? message.createdAt,
      text: JSON.stringify(message.text ?? message.content ?? message.tool ?? "").slice(
        0,
        400,
      ),
    }));
  };
  const status = async () => {
    const shot = await chatInputSnapshot(manager, session).catch((error) => ({
      error: error.message,
    }));
    const composer = shot.error
      ? shot.error
      : claudeComposerState(shot.raw, shot.pane, shot.composer).state;
    const activity = await fixture.application.activity
      ?.read(await manager.get(session.id))
      .catch((error) => ({ error: error.message }));
    return {
      composer,
      activity: activity?.state ?? activity ?? null,
      source: [activity?.source, activity?.event].join("/"),
    };
  };
  const receiptOf = async (deliveryId) => {
    const delivery = fixture.application.chatDelivery;
    const file = delivery.file(session.id, deliveryId);
    const stored = delivery.read(file);
    const body = stored ? { ...delivery.result(stored, file), ...stored } : null;
    const result = { status: body ? 200 : 404 };
    return result.status === 200
      ? Object.fromEntries(
          [
            "status",
            "waiting",
            "reason",
            "code",
            "confirmation",
            "command",
            "acceptedAt",
            "notices",
            "dismissed",
          ]
            .filter((key) => body[key] !== undefined)
            .map((key) => [key, body[key]]),
        )
      : { http: result.status, body };
  };
  const post = async (text) => {
    const deliveryId = randomUUID();
    const started = performance.now();
    const result = await fixture.request(`/api/sessions/${session.id}/input`, {
      method: "POST",
      body: { deliveryId, deliveryScope: scope, text, submit: true },
      signal: AbortSignal.timeout(60000),
    });
    const body = await result.json();
    return {
      deliveryId,
      http: result.status,
      ms: Math.round(performance.now() - started),
      body,
    };
  };
  /** Sample receipt, composer and activity until `waitMs` passed; log changes only. */
  const watch = async (label, deliveryId, waitMs) => {
    const started = performance.now();
    const timeline = [];
    let last;
    while (performance.now() - started < waitMs) {
      const sample = { receipt: await receiptOf(deliveryId), ...(await status()) };
      const key = JSON.stringify(sample);
      if (key !== last) {
        timeline.push({ ms: Math.round(performance.now() - started), ...sample });
        last = key;
      }
      await sleep(200);
    }
    out(`${label}: timeline`, timeline);
  };
  const deliveries = [];
  let seenLines = (await transcriptLines()).length;
  let seenChat = 0;
  const report = async (label) => {
    out(
      `${label}: screen`,
      (await capture()).trimEnd().split("\n").slice(-22).join("\n"),
    );
    const lines = await transcriptLines();
    out(`${label}: new transcript records`, lines.slice(seenLines).map(brief));
    seenLines = lines.length;
    const messages = await chat();
    out(`${label}: chat rows (new)`, messages.slice(seenChat));
    seenChat = messages.length;
  };
  const runStep = async (step, prefix = "") => {
    const label = prefix + step.name;
    if (!step.text) {
      if (step.keys) await keys(...step.keys);
      out(`${label}: KEYS`, step.keys || []);
      const started = performance.now();
      const seen = [];
      while (performance.now() - started < step.waitMs) {
        const sample = JSON.stringify(await status());
        if (sample !== seen.at(-1)) seen.push(sample);
        await sleep(200);
      }
      out(`${label}: status changes`, seen);
      await report(label);
      return;
    }
    if (step.pre) {
      for (const key of step.pre) {
        await keys(key);
        await sleep(150);
      }
      await sleep(500);
      out(`${label}: after typing ${step.pre.join("")}`, {
        ...(await status()),
        screen: (await capture()).trimEnd().split("\n").slice(-4),
      });
    }
    out(`${label}: SEND`, step.text);
    const sent = await post(step.text);
    out(`${label}: POST result`, {
      http: sent.http,
      ms: sent.ms,
      status: sent.body.status,
      waiting: sent.body.waiting,
      reason: sent.body.reason,
      code: sent.body.code,
      confirmation: sent.body.confirmation,
      command: sent.body.command,
      notices: sent.body.notices,
      keys: Object.keys(sent.body),
    });
    deliveries.push({ step: label, text: step.text, deliveryId: sent.deliveryId });
    await watch(label, sent.deliveryId, step.waitMs ?? 3000);
    await report(label);
    for (const next of step.then || []) await runStep(next, `${label} > `);
    if (step.then) {
      out(`${label}: receipt at end`, await receiptOf(sent.deliveryId));
    }
  };
  out("start: status", await status());
  for (const step of steps) if (!only || only.includes(step.name)) await runStep(step);
  await sleep(1000);
  await report("final");
  if (options.includes("--record")) {
    const delivery = fixture.application.chatDelivery;
    const body = await (await fixture.request(`/api/sessions/${session.id}/chat`)).json();
    out("record", {
      deliveries: deliveries.map((entry) => {
        const file = delivery.file(session.id, entry.deliveryId);
        return { ...entry, receipt: delivery.result(delivery.read(file), file) };
      }),
      messages: body.messages.filter((message) => message.role !== "assistant"),
    });
  }
  out(
    "provider markers",
    provider.events.filter((e) => e.kind === "request").map((e) => e.marker),
  );
}
