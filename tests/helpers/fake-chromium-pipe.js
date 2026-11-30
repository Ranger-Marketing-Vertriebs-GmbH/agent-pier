import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/**
 * A fake Chromium spoken to over `--remote-debugging-pipe`: `spawn` returns a child
 * whose fd 3 (our input) and fd 4 (its output) are PassThroughs answering CDP.
 * `answer(message, child)` may return a result, `{ error }`, or undefined for `{}`;
 * `Browser.close` answers and exits (unless `quitOnClose` is false). `kill(pid, signal)` ends a fake child for any
 * signal but 0 and throws ESRCH for a pid that is not alive.
 */
export function fakeChromium({
  answer = () => undefined,
  firstPid = 4000,
  // false: a browser that answers Browser.close but keeps running.
  quitOnClose = true,
} = {}) {
  const launches = [];
  const kills = [];
  const alive = new Map();
  let nextPid = firstPid;

  function exit(child, signal = null) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    alive.delete(child.pid);
    if (signal) child.signalCode = signal;
    else child.exitCode = 0;
    child.input.end();
    child.output.end();
    child.emit("exit", child.exitCode, child.signalCode);
  }

  function spawn(command, args, options) {
    const child = new EventEmitter();
    const input = new PassThrough();
    const output = new PassThrough();
    Object.assign(child, {
      pid: nextPid++,
      exitCode: null,
      signalCode: null,
      input,
      output,
      stdio: [null, null, null, input, output],
      unref() {},
      received: [],
      event(method, params, sessionId) {
        output.write(`${JSON.stringify({ method, params, sessionId })}\0`);
      },
      exit: (signal) => exit(child, signal),
    });
    const reply = (message) => {
      const result = answer(message, child) ?? {};
      if (output.writableEnded) return;
      const { id, sessionId } = message;
      output.write(
        `${JSON.stringify(result.error ? { id, error: result.error, sessionId } : { id, result, sessionId })}\0`,
      );
      if (message.method === "Browser.close" && quitOnClose)
        setImmediate(() => exit(child));
    };
    let buffer = "";
    input.setEncoding("utf8");
    input.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\0")) >= 0) {
        const message = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        child.received.push(message);
        // A real pipe answers on a later turn, never within the write.
        setImmediate(() => reply(message));
      }
    });
    alive.set(child.pid, child);
    launches.push({ command, args, options, child });
    return child;
  }

  function kill(pid, signal) {
    kills.push([pid, signal]);
    const child = alive.get(Math.abs(pid));
    if (!child) throw Object.assign(Error("ESRCH"), { code: "ESRCH" });
    if (signal !== 0) exit(child, signal);
  }

  // A browser of an earlier AgentPier run: alive until a signal ends it.
  function orphan(pid) {
    const child = new EventEmitter();
    Object.assign(child, { pid, exitCode: null, signalCode: null });
    child.input = child.output = new PassThrough();
    alive.set(pid, child);
    return child;
  }

  return { spawn, kill, orphan, launches, kills, alive };
}
