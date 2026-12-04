// A granted tool's MCP server as a session's CLI starts it: `node session-tool-main.js
// <spec file>`. The private spec file (session-tool-access.js) holds the row's command,
// arguments and environment, so no value of the row ever appears on a command line.
// Runs the server with the CLI's stdio and leaves with its exit.
import { spawn } from "node:child_process";
import fs from "node:fs";

const [specFile] = process.argv.slice(2);
let spec;
try {
  spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
  if (typeof spec?.command !== "string" || !Array.isArray(spec.args)) throw Error();
} catch {
  process.stderr.write("AgentPier: this session's tool grant is no longer readable.\n");
  process.exit(1);
}
const child = spawn(spec.command, spec.args, {
  stdio: "inherit",
  env: { ...process.env, ...(spec.env ?? {}) },
  ...(typeof spec.cwd === "string" ? { cwd: spec.cwd } : {}),
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => child.kill(signal));
child.on("error", (error) => {
  process.stderr.write(`AgentPier: the tool could not start (${error.code}).\n`);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
