import fs from "node:fs";
import path from "node:path";
import { agentShellFile } from "../repositories/github-credentials.js";

// A runtime whose agent shell does not run through AgentPier's exec wrapper (Hermes:
// its commands inherit the gateway's environment) gets the variables of the agent's
// GitHub shell-env.sh (github-credentials.js prepareAgent) as its own environment.

// The values of one `export A='x' B=y` line as written by prepareAgent (shellQuote:
// single-quoted parts and \' for a quote, or plain words); null for anything else.
function exportsOf(line) {
  if (!line.startsWith("export ")) return null;
  const pairs = [];
  let at = "export ".length;
  while (at < line.length) {
    const name = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line.slice(at));
    if (!name) return null;
    at += name[0].length;
    let value = "";
    while (at < line.length && line[at] !== " ") {
      if (line[at] === "'") {
        const end = line.indexOf("'", at + 1);
        if (end === -1) return null;
        value += line.slice(at + 1, end);
        at = end + 1;
      } else if (line.startsWith("\\'", at)) {
        value += "'";
        at += 2;
      } else if (/[A-Za-z0-9_./:@,+-]/.test(line[at])) value += line[at++];
      else return null;
    }
    pairs.push([name[1], value]);
    while (line[at] === " ") at++;
  }
  return pairs;
}

/**
 * The variables the GitHub shell-env.sh of an agent names, for the first folder of
 * `pathPrepend` that is such a folder's bin/ (github-sessions/agent-<id>/bin): `{}`
 * without one, or when the file is missing or holds a line of another form (warned).
 */
export function githubShellVariables(pathPrepend = []) {
  const marker = pathPrepend.find(
    (dir) =>
      typeof dir === "string" &&
      path.basename(dir) === "bin" &&
      path.basename(path.dirname(dir)).startsWith("agent-") &&
      path.basename(path.dirname(path.dirname(dir))) === "github-sessions",
  );
  if (!marker) return {};
  let text;
  try {
    text = fs.readFileSync(path.join(path.dirname(marker), agentShellFile), "utf8");
  } catch {
    return {};
  }
  const variables = {};
  for (const line of text.split("\n")) {
    // Comments, and `unset` of variables a gateway environment built from nothing
    // never has.
    if (!line || line.startsWith("#") || line.startsWith("unset ")) continue;
    const pairs = exportsOf(line);
    if (!pairs) {
      // Without the line or the folder: they name paths and may name an access token.
      console.warn(
        "An agent's GitHub shell-env.sh has a line AgentPier cannot read; its Hermes shell gets no GitHub variables.",
      );
      return {};
    }
    for (const [name, value] of pairs) variables[name] = value;
  }
  return variables;
}
