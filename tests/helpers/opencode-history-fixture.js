// An OpenCode session's history as AgentPier reads it: ProviderHistory with the fake
// server of 2.7.0 (opencode-server-fixture.js) as the session's running server, and an
// `opencode` whose `serve --stdio` answers from what was stored once that is gone.
// The recorded session comes from tests/fixtures/opencode2: made with a real 2.7.0 and
// a scripted model, only the project folder replaced (`/work`).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { ProviderHistory } from "../../server/features/chat/provider-history.js";
import { fakeOpenCodeServer } from "./opencode-server-fixture.js";

export const NATIVE = "ses_fixtureparent0000000000000";
const recorded = (name) =>
  JSON.parse(
    fs.readFileSync(new URL(`../fixtures/opencode2/${name}.json`, import.meta.url)),
  );
export const recordedMessages = () => recorded("messages");
/** `{ info, children, child }`: the session, its subagents and one of them exported. */
export const recordedSession = () => recorded("session");

export const user = (id, text = id, extra = {}) => ({
  id: `msg_${id}`,
  time: { created: 1000 },
  type: "user",
  text,
  ...extra,
});
export const reply = (id, content = [{ type: "text", text: id }], extra = {}) => ({
  id: `msg_${id}`,
  time: { created: 2000, completed: 3000 },
  type: "assistant",
  agent: "build",
  model: { providerID: "spike", id: "spike-model" },
  content,
  tokens: { input: 42, output: 5, reasoning: 0, cache: { read: 3, write: 0 } },
  ...extra,
});

const cliSource = `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
import { fakeOpenCodeServer } from ${JSON.stringify(
  new URL("./opencode-server-fixture.js", import.meta.url).href,
)};
const dir = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
const password = process.env.OPENCODE_SERVER_PASSWORD;
fs.appendFileSync(
  path.join(dir, "calls"),
  JSON.stringify({
    args,
    pid: process.pid,
    protected: /^[0-9a-f]{64}$/.test(password),
    config: process.env.XDG_CONFIG_HOME,
    data: process.env.XDG_DATA_HOME,
  }) + "\\n",
);
if (fs.existsSync(path.join(dir, "broken"))) process.exit(1);
const server = await fakeOpenCodeServer({ password });
for (const name of fs.readdirSync(dir).filter((name) => name.endsWith(".json"))) {
  const stored = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
  const session = { permissions: [], forms: [], inbox: [], running: false, ...stored };
  server.sessions.set(stored.info.id, session);
}
process.stdin.resume().once("end", () => process.exit(0));
console.log(JSON.stringify({ url: server.url }));
`;

export async function openCodeHistory(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "opencode-history-")),
  );
  const folder = (name) => {
    fs.mkdirSync(path.join(root, name));
    return path.join(root, name);
  };
  const [home, cwd, bin] = ["home", "project", "bin"].map(folder);
  const accounts = new AccountStore({ dataDir: path.join(root, "data"), home });
  const server = await fakeOpenCodeServer({ directory: cwd, password: "a".repeat(64) });
  let state = { url: server.url, password: server.password, pid: process.pid };
  const history = new ProviderHistory({
    accounts,
    home,
    serverState: (id) => (id === session.id ? state : null),
  });
  const session = {
    id: "local",
    tool: "opencode",
    accountId: accounts.create({ name: "one", tool: "opencode" }).id,
    cwd,
    status: "running",
  };
  const cli = path.join(bin, "opencode.mjs");
  fs.writeFileSync(cli, cliSource, { mode: 0o700 });
  history.executable = () => cli;
  t.after(async () => {
    await history.close();
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const add = (info = {}, messages = []) => {
    const id = info.id ?? NATIVE;
    const time = { created: 1, updated: 2 };
    server.sessions.set(id, {
      info: {
        id,
        projectID: "global",
        title: "Fixture",
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time,
        ...info,
        location: info.location ?? { directory: cwd },
      },
      messages,
      permissions: [],
      forms: [],
      inbox: [],
      running: false,
    });
    return server.sessions.get(id);
  };
  const calls = () => {
    const file = path.join(bin, "calls");
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
  };
  return {
    root,
    cwd,
    server,
    history,
    session,
    add,
    /** The CLI's calls so far, as `{ args, pid, protected, config, data }`. */
    calls,
    /** Points the session's server elsewhere, or nowhere. */
    serve: (next) => (state = next),
    /** From now on the CLI cannot start a server. */
    breakCli: () => fs.writeFileSync(path.join(bin, "broken"), ""),
    /** Stores the sessions as they are; the session's server goes unless `running`. */
    store({ running = false } = {}) {
      for (const [id, { info, messages }] of server.sessions)
        fs.writeFileSync(
          path.join(bin, `${id}.json`),
          JSON.stringify({ info, messages }, null, 2),
        );
      if (running) return;
      state = null;
      session.status = "stopped";
    },
    /** Every page from the newest on: its messages in reading order. */
    async pages(first) {
      const found = [];
      let page = first ?? (await history.readPage(session, NATIVE));
      for (;;) {
        found.unshift(page.messages);
        if (!page.next) return found;
        page = await history.readPage(session, NATIVE, page.next);
      }
    },
  };
}
