// Leads a mod's process group. The supervisor starts this file detached, with an IPC
// channel, and passes the mod entry as the only argument. The guard kills the whole
// group when the supervisor's process is gone, however it died, so a mod that ignores
// stdin EOF (and its own children) cannot outlive the server. stdio and env pass
// through to the mod unchanged. Node built-ins and the guard only.
import { spawn } from "node:child_process";
import { guardProcessGroup } from "../../lib/process-group-guard.js";

await guardProcessGroup();
const child = spawn(process.execPath, [process.argv[2]], {
  stdio: "inherit",
  env: process.env,
});
child.on("error", () => process.exit(1));
child.on("exit", (code) => process.exit(code ?? 1));
