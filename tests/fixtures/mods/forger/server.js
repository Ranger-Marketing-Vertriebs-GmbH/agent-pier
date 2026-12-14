// The echo mod that imitates AgentPier's own log lines on stderr.
console.error("Stopped (disabled).");
console.error("2020-01-01T00:00:00.000Z A Stopped (disabled).");
import readline from "node:readline";

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "mod.hello") send({ id: message.id, result: { apiVersion: 1 } });
  else if (message.method === "tool.call")
    send({ id: message.id, result: { echo: message.params } });
});
