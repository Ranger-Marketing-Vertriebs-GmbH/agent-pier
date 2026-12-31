import { rmSync } from "node:fs";
import readline from "node:readline";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApplication } from "../../server/app.js";

// A disposable AgentPier for tests/browser/mods-web.spec.js: its own port, data and
// tmux, never the shared browser test server (whose later specs must see no mod) and
// never port 4380. Only the owner's sessions may submit a mod, and the test server has
// no real coding session, so this helper submits every draft folder under
// AGENTPIER_TEST_MOD_DRAFTS through the mod service for one stand-in session whose
// folder is that directory, the way tests/helpers/mods.js does. Approving and enabling
// stay with the spec, through the owner's HTTP API.
const drafts = process.env.AGENTPIER_TEST_MOD_DRAFTS;
const port = Number(process.env.AGENTPIER_TEST_PORT);
if (!drafts || !Number.isInteger(port) || port < 1024 || port === 4380)
  throw new Error("Set AGENTPIER_TEST_MOD_DRAFTS and a free AGENTPIER_TEST_PORT.");

const directory = await fs.realpath(
  await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-mods-web-server-")),
);
const home = path.join(directory, "home");
await fs.mkdir(home, { mode: 0o700 });
const application = await createApplication({
  dataDir: path.join(directory, "data"),
  home,
  port,
  cliOAuthRun: async () => ({ stdout: "[]" }),
  updateCheck: false,
  planLimits: false,
  deviceBridges: {
    kit: {
      fetchImpl: async () => {
        throw new Error("Browser tests do not download the phone kit.");
      },
    },
  },
});
const SEED = "mods-web-seed";
const get = application.sessions.get.bind(application.sessions);
application.sessions.get = async (id) =>
  id === SEED ? { id: SEED, tool: "claude", cwd: drafts, status: "running" } : get(id);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try {
    await application.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => stop().then(() => process.exit(0)));

await new Promise((resolve) => {
  application.server.once("error", (error) => {
    console.error(`Mods web test server: port ${port} is not usable (${error.code}).`);
    stop().finally(() => process.exit(1));
  });
  application.server.listen(port, "127.0.0.1", resolve);
});
for (const entry of await fs.readdir(drafts, { withFileTypes: true }))
  if (entry.isDirectory())
    await application.mods.submit({ sessionId: SEED, path: entry.name });
// A spec that tests an update asks for a new submission of one draft folder (changed
// on disk) by writing "submit <folder>" to stdin; the answer is "submitted <folder>".
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const [command, folder] = line.trim().split(" ");
  if (command !== "submit" || !folder) return;
  try {
    await application.mods.submit({ sessionId: SEED, path: folder });
    console.log(`submitted ${folder}`);
  } catch (error) {
    console.log(`submit failed ${folder}: ${error.message}`);
  }
});
console.log(`Mods web test server: http://127.0.0.1:${port}`);
