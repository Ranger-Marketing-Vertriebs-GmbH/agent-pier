// Speaks the wire protocol by hand to answer a filter with a chosen wrong shape: the
// first line of `mode` in the storage dir picks it (number, null, long, extra, veto).
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const mode = () => {
  try {
    return fs
      .readFileSync(path.join(process.env.AGENTPIER_MOD_STORAGE, "mode"), "utf8")
      .trim();
  } catch {
    return "number";
  }
};
const answers = {
  number: () => ({ value: 5 }),
  null: () => ({ value: null }),
  string: () => "nope",
  long: (value) => ({ value: { ...value, title: "x".repeat(10000) } }),
  extra: (value) => ({ value: { ...value, secret: "extra key" } }),
  veto: () => ({ veto: "yes" }),
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "mod.hello") send({ id: message.id, result: { apiVersion: 1 } });
  else if (message.method === "hook.filter")
    send({ id: message.id, result: answers[mode()](message.params.value) });
});
