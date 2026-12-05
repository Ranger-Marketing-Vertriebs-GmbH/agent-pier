import path from "node:path";
import { execFile as nodeExecFile } from "node:child_process";

/**
 * The arguments of a `tailscale` call; `AGENTPIER_TAILSCALE_SOCKET` selects another
 * tailscaled and must be an absolute path without control characters.
 */
export function tailscaleArgs(args, env = process.env) {
  const socket = env.AGENTPIER_TAILSCALE_SOCKET;
  if (socket && (!path.isAbsolute(socket) || /[\x00-\x1f]/.test(socket)))
    throw Error("Tailscale socket must be an absolute path.");
  return [...(socket ? [`--socket=${socket}`] : []), ...args];
}

/**
 * Runs the Tailscale CLI; resolves its stdout, rejects with `stdout` and `stderr` on
 * the error (Tailscale prints login and consent links to either).
 */
export async function runTailscale(
  args,
  { env = process.env, execFile = nodeExecFile, timeout = 30000 } = {},
) {
  const argv = tailscaleArgs(args, env);
  return new Promise((resolve, reject) =>
    execFile(
      "tailscale",
      argv,
      { encoding: "utf8", timeout, env },
      (error, stdout, stderr) =>
        error ? reject(Object.assign(error, { stdout, stderr })) : resolve(stdout),
    ),
  );
}

const authLink = /https:\/\/login\.tailscale\.com\/\S+/;

/** The Tailscale login or consent link in a failed call's output, if any. */
export function tailscaleAuthUrl(error) {
  const text = `${error?.stdout ?? ""}\n${error?.stderr ?? ""}\n${error?.message ?? ""}`;
  return text.match(authLink)?.[0] ?? null;
}

/** What a failed Tailscale call printed: stderr and stdout, else the error message. */
export function tailscaleOutput(error) {
  const output = [error?.stderr, error?.stdout]
    .map((value) => String(value ?? "").trim())
    .filter(Boolean)
    .join("\n");
  return output || String(error?.message || error).trim();
}
