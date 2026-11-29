// The entry of the device bridge bundle (vite.bridge.config.js): runs a command of
// main.js with this process's arguments, streams and signals, then exits with its
// code. Everything testable lives in main.js.
import { fileURLToPath } from "node:url";
import { main } from "./main.js";

const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => stop.abort(signal));
const code = await main(process.argv.slice(2), {
  self: fileURLToPath(import.meta.url),
  signal: stop.signal,
});
process.exitCode = code;
