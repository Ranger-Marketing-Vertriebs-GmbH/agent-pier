import http from "node:http";
import fs from "node:fs/promises";
import { claudeModReport } from "./claude-mod-events.js";

// The bridge mod's way in: HTTP over a private Unix socket beside the request
// broker's (the mod runtime only speaks HTTP, `$.http.fetch` with `socketPath`).
// Every request authenticates like a native channel does: the launch token of
// `requests/<id>.launch.json`, for a Claude Code session that still runs on the same
// profile. Nothing here logs a body; a refused request says only its status.
export const claudeModPath = "/claude-mod/v1/events";
// The mod's long-poll for AgentPier's commands (claude-mod-commands.js): held until a
// command or the hold time, so every running session keeps one connection open.
export const claudeCommandsPath = "/claude-mod/v1/commands";
const maxBody = 1024 * 1024;

const reply = (res, status, body) => {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    connection: "close",
  });
  res.end(body ? JSON.stringify(body) : "{}");
};

/**
 * `authenticate(sessionId, token)` resolves the owner or `{status}` (401: not this
 * launch, 410: the session no longer runs); `deliver(owner, {events, prompts})`
 * returns what the mod should know (`{resync: true}` when text offsets no longer fit).
 * `poll(owner, closed, instance, cli, turn)` answers a command poll of mod copy `instance`
 * that names Claude Code version `cli` and the running turn (null: the request closed first); a server
 * without it answers the route 404, and the mod stops polling.
 */
export async function listenClaudeMod({ socketPath, authenticate, deliver, poll }) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    let size = 0;
    let refused = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBody && !refused) {
        refused = true;
        reply(res, 413);
        req.destroy();
      } else if (!refused) chunks.push(chunk);
    });
    req.on("error", () => {});
    req.on("end", async () => {
      if (refused) return;
      try {
        const polling = req.method === "GET" && req.url === claudeCommandsPath && poll;
        if (!polling && (req.method !== "POST" || req.url !== claudeModPath))
          return reply(res, 404);
        const closed = new Promise((resolve) => res.once("close", resolve));
        const token = /^Bearer ([a-f0-9]{64})$/.exec(
          req.headers.authorization || "",
        )?.[1];
        const sessionId = req.headers["x-agentpier-session"];
        const owner = token && (await authenticate(sessionId, token));
        if (!owner || owner.status) return reply(res, owner?.status || 401);
        if (polling) {
          // The mod copy that polls (a reload makes a new one): one name per copy.
          const instance = req.headers["x-agentpier-instance"];
          if (typeof instance !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(instance))
            return reply(res, 400);
          // Its Claude Code version (claude-mod-commands.js checks the value).
          const answer = await poll(
            owner,
            closed,
            instance,
            req.headers["x-agentpier-cli"],
            req.headers["x-agentpier-turn"],
          );
          return answer ? reply(res, 200, answer) : undefined;
        }
        let report;
        try {
          report = claudeModReport(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          return reply(res, 400);
        }
        reply(res, 200, (await deliver(owner, report)) || {});
      } catch {
        reply(res, 500);
      }
    });
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 1000;
  // Each running session holds one command poll beside its event posts.
  server.maxConnections = 256;
  await fs.rm(socketPath, { force: true });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  await fs.chmod(socketPath, 0o600);
  return {
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await fs.rm(socketPath, { force: true });
    },
  };
}
