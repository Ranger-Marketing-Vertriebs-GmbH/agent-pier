// The entry of the device bridge bundle (vite.bridge.config.js): runs a command of
// main.js with this process's arguments, streams and signals, then exits with its
// code. Everything testable lives in main.js.
//
// SIGTERM and SIGINT stop `start` in order; any other command ends at once. SIGUSR2
// to a running `start` is the `update` command's request. The
// handlers stay for the whole run: in a terminal, Ctrl-C reaches the launcher and
// this process together and the launcher forwards it too, so a second signal must
// not cut `start` short.
import os from "node:os";
import { fileURLToPath } from "node:url";
import { main } from "./main.js";

const args = process.argv.slice(2);
const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => {
    if (args[0] === "start") stop.abort(signal);
    else process.exit(128 + os.constants.signals[signal]);
  });
const code = await main(args, {
  self: fileURLToPath(import.meta.url),
  signal: stop.signal,
  // `update` asks a running `start` with SIGUSR2 (update-command.js).
  onExit: (listener) => process.once("exit", listener),
  onUpdateRequest: (listener) => {
    process.on("SIGUSR2", listener);
    return () => process.off("SIGUSR2", listener);
  },
});
process.exitCode = code;
// Whatever still holds the event loop (a kept-alive socket) does not hold the exit.
setTimeout(() => process.exit(code), 2000).unref();
