// A fake `claude` and `codex` for the plan limits: answers the sign-in status and the
// limits of each account from a file, and logs every run.
import fs from "node:fs/promises";
import path from "node:path";

/** What the fake knows about its owner; nothing of it may leave the driver. */
export const PRIVATE = ["owner@example.invalid", "provider-account-7f3a", "raw-cli-text"];

const source = (directory, dataDir) => `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const directory = ${JSON.stringify(directory)};
const profiles = ${JSON.stringify(path.join(dataDir, "profiles") + path.sep)};
const args = process.argv.slice(2);
const codex = path.basename(process.argv[1]) === "codex";
const home = (codex ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR) || "";
const id = home.startsWith(profiles)
  ? home.slice(profiles.length).split(path.sep)[0]
  : codex ? "local-codex" : "local-claude";
const kind = args.includes("status") ? "status" : args.includes("/usage") || args.includes("app-server") ? "limits" : args.includes("login") ? "login" : "other";
const log = (event) =>
  fs.appendFileSync(path.join(directory, "log"), JSON.stringify({
    event, id, kind, pid: process.pid, args, cwd: process.cwd(), files: fs.readdirSync("."),
  }) + "\\n");
const read = () => {
  try { return JSON.parse(fs.readFileSync(path.join(directory, id + ".json"), "utf8")); } catch { return { signedIn: false }; }
};
const plan = read();
if (kind === "status" && plan.statusHangs) {
  // Neither answers nor ends on SIGTERM.
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
  log("status");
} else if (kind === "status") {
  // plan.login: how the account is signed in, by default with its plan.
  if (codex) console.error(plan.signedIn ? "Logged in using " + (plan.login || "ChatGPT") : "Not logged in");
  else console.log(JSON.stringify({ loggedIn: plan.signedIn, authMethod: plan.login || "claude.ai", email: ${JSON.stringify(PRIVATE[0])} }));
  process.exitCode = plan.signedIn ? 0 : 1;
} else if (kind === "login") {
  // A sign-in session: open until the account is signed in.
  setInterval(() => read().signedIn && process.exit(0), 50);
} else if (kind === "limits") {
  // Stores a refreshed login while it is being ended, like the real CLIs.
  if (plan.storesLogin) process.on("SIGTERM", () => setTimeout(() => {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "refreshed-login"), "x");
    process.exit(0);
  }, 300));
  log("start");
  const [email, account, raw] = ${JSON.stringify(PRIVATE)};
  const finish = (answer) => setTimeout(() => {
    if (plan.fail) { console.error(raw, email); process.exit(1); }
    log("end");
    answer();
  }, plan.delay || 0);
  if (plan.hang) setInterval(() => {}, 1000);
  else if (!codex)
    finish(() => console.log(JSON.stringify({
      is_error: false, num_turns: plan.turns || 0, session_id: account, result: [raw, email, plan.usage].join("\\n"),
    })));
  else
    require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
      const { id: request, method } = JSON.parse(line);
      const send = (result) => console.log(JSON.stringify({ id: request, result }));
      if (method === "initialize") send({ userAgent: raw });
      if (method === "account/rateLimits/read")
        finish(() => send({
          accountId: account, email,
          rateLimitsByLimitId: { codex: { limitId: "codex", primary: plan.primary, credits: { balance: raw } } },
        }));
    });
}
`;

/** Installs both fakes below `root`; `plan(id, value)` sets an account's answers. */
export async function planLimitsCli(root, dataDir) {
  const directory = path.join(root, "plan-cli");
  await fs.mkdir(directory, { recursive: true });
  for (const name of ["claude", "codex"])
    await fs.writeFile(path.join(directory, name), source(directory, dataDir), {
      mode: 0o700,
    });
  const runs = async () =>
    (await fs.readFile(path.join(directory, "log"), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return {
    tools: () =>
      ["claude", "codex"].map((id) => ({
        id,
        installed: true,
        path: path.join(directory, id),
      })),
    plan: (id, value) =>
      fs.writeFile(
        path.join(directory, `${id}.json`),
        JSON.stringify({ signedIn: true, ...value }),
      ),
    runs,
    /** Resolves with the start of the `count`th limits run of `id` (or another event). */
    async started(id, count = 1, event = "start") {
      for (let attempt = 0; attempt < 1000; attempt++) {
        const starts = (await runs()).filter(
          (run) => run.event === event && run.id === id,
        );
        if (starts.length >= count) return starts[count - 1];
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`The fake CLI did not start for ${id}`);
    },
  };
}
