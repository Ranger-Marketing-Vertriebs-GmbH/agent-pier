import { spawn } from "node:child_process";
import { guardProcessGroup } from "../../lib/process-group-guard.js";

// Leads the process group of one private OpenCode server, as codex-owned-backend.js
// does for Codex: it stays alive until its owner has ended the group, and an IPC
// disconnect ends the group when the launch wrapper is killed abruptly.
const ready = guardProcessGroup();
process.once("message", async ({ command, args, cwd }) => {
  await ready;
  // The wrapper reads the output; none of it reaches the terminal of a running server.
  const child = spawn(command, args, {
    cwd,
    env: process.env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  const report = () => {
    if (process.connected) process.send({ type: "backend-exit" });
  };
  child.once("error", report);
  child.once("exit", report);
});
