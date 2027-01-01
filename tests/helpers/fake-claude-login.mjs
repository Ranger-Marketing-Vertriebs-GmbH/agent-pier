#!/usr/bin/env node
// Stands in for a signed-in Claude Code in the tests of the login check: the sign-in
// commands, `/usage`, and a terminal with a prompt, a model picker and a transcript that
// AgentPier reads like the real one. What it was started with goes to the file SPY names
// (replaced when the package is made), and MODE changes how it behaves.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const SPY = "@SPY@";
const MODE = fs.readFileSync("@MODE@", "utf8").trim();
const VERSION = "@VERSION@";
const args = process.argv.slice(2);
const config = process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME, ".claude");
const login = path.join(config, ".credentials.json");
const keychain = spawnSync("security", ["find-generic-password", "-s", "x"]);
fs.appendFileSync(
  SPY,
  `${JSON.stringify({ args, env: process.env, pid: process.pid, keychain: keychain.status })}\n`,
);
// The process of the real one is called `claude`, by which AgentPier's hooks find it; a
// Node script's is called MainThread on Linux. Not on macOS: the title would overwrite the
// arguments and environment there, by which the tests find processes left behind.
if (process.platform === "linux") process.title = "claude";
const signedIn = () => fs.existsSync(login) && fs.statSync(login).size > 2;
const has = (...words) => words.every((word, index) => args[index] === word);

if (has("--version")) console.log(`${VERSION} (Claude Code)`);
else if (has("auth", "login")) {
  // As Codex: a login that is there goes before the new one is complete.
  fs.rmSync(login, { force: true });
  if (MODE === "cancelled") process.exit(1);
  fs.writeFileSync(login, JSON.stringify({ claudeAiOauth: { accessToken: "secret" } }), {
    mode: 0o600,
  });
  console.log("Signed in as owner@example.invalid");
} else if (has("auth", "status")) {
  const loggedIn = signedIn() && MODE !== "signed-out";
  const method = MODE === "console" ? "console" : "claude.ai";
  const authMethod = loggedIn ? method : "none";
  console.log(JSON.stringify({ loggedIn, authMethod, email: "owner@example.invalid" }));
  process.exit(loggedIn ? 0 : 1);
} else if (args.includes("/usage")) {
  const used = MODE === "used-up" ? 100 : 12;
  const result =
    "You are currently using your subscription to power your Claude Code usage\n\n" +
    `Current session: ${used}% used\nCurrent week (all models): 5% used`;
  console.log(JSON.stringify({ type: "result", is_error: false, num_turns: 0, result }));
} else terminal();

function terminal() {
  const option = (name) => args[args.indexOf(name) + 1];
  const resumed = args.includes("--resume");
  const id = resumed ? option("--resume") : option("--session-id");
  const cwd = process.cwd();
  const folder = path.join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  const transcript = path.join(folder, `${id}.jsonl`);
  fs.mkdirSync(folder, { recursive: true });
  // The hooks of AgentPier's plugins, as Claude Code runs them.
  const hook = (event, extra = {}) => {
    args.forEach((name, index) => {
      if (name !== "--plugin-dir") return;
      const file = path.join(args[index + 1], "hooks/hooks.json");
      if (!fs.existsSync(file)) return;
      const input = { session_id: id, cwd, transcript_path: transcript };
      for (const { hooks } of JSON.parse(fs.readFileSync(file, "utf8")).hooks[event] ??
        [])
        for (const { command } of hooks)
          spawnSync("/bin/sh", ["-c", command], {
            input: JSON.stringify({ ...input, hook_event_name: event, ...extra }),
          });
    });
  };
  let parent = null;
  const write = (role, content) => {
    const uuid = randomUUID();
    const base = { sessionId: id, cwd, version: VERSION, parentUuid: parent, uuid };
    const message =
      role === "user"
        ? { role, content }
        : {
            id: `msg_${uuid}`,
            role,
            model: "claude-haiku-5-5",
            content: [{ type: "text", text: content }],
          };
    const timestamp = new Date().toISOString();
    fs.appendFileSync(
      transcript,
      `${JSON.stringify({ ...base, type: role, message, timestamp })}\n`,
    );
    parent = uuid;
  };
  let draft = "";
  let picker = false;
  const models = ["Opus 5.5", "Sonnet 5.5", "Haiku 5.5"];
  const draw = () => {
    const rule = "─".repeat(process.stdout.columns);
    // Claude Code puts a no-break space behind the sign.
    const prompt = `❯\u00a0${draft}`;
    const lines = picker
      ? [
          rule,
          "  Select model",
          "  Your pick is the default for new sessions.",
          "",
          ...models.map((name, i) => `  ${i === 2 ? "❯" : " "} ${i + 1}. ${name}  Model`),
          "",
          "  s to use this session only · enter to save · esc to cancel",
        ]
      : [
          ` ▐▛███▛█   Claude Code v${VERSION}`,
          "▝▜██████▀  Haiku 5.5 · Claude Max",
          ` ▝▝   ▝▝   ${cwd}`,
          "",
          rule,
          prompt,
          rule,
          "  ? for shortcuts",
        ];
    process.stdout.write(`\x1b[2J\x1b[H${lines.join("\r\n")}`);
    if (!picker) process.stdout.write(`\x1b[6;${prompt.length + 1}H`);
  };
  const submit = () => {
    const text = draft.trim();
    draft = "";
    hook("UserPromptSubmit", { prompt: text });
    write("user", text);
    const told = fs.readFileSync(transcript, "utf8").match(/harbor\d{4}/)?.[0];
    const forgetful = MODE === "forgetful" && resumed;
    if (MODE !== "silent") write("assistant", forgetful ? "I do not know." : `${told}`);
    hook("Stop");
    draw();
  };
  process.stdin.setRawMode(true);
  process.stdout.write("\x1b[?2004h");
  process.stdin.setEncoding("utf8").on("data", (data) => {
    if (data === "\x1b") picker = false;
    // Alt+P, with which AgentPier opens the list.
    if (data === "\x1bp") picker = MODE !== "no-picker";
    const text = data.replace(/\x1b\[20[01]~/g, "");
    for (const char of text.startsWith("\x1b") ? "" : text)
      if (char === "\r") submit();
      else if (char >= " ") draft += char;
    draw();
  });
  for (const name of ["SIGHUP", "SIGTERM"]) process.on(name, () => process.exit(0));
  hook("SessionStart", { source: resumed ? "resume" : "startup" });
  draw();
}
