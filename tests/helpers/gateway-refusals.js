import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { gatewayRefusals } from "../../server/features/assistants/runtimes/openclaw/gateway-client.js";

// The Gateway's reason for a refusal: GatewayClient keeps it off its errors, so a
// failed native contract says only "UNAVAILABLE", and its Gateway log is gone with the
// data directory. The contracts print it instead (process-guard.js), without
// paths, ids or tokens.

/** One log line for a refusal published on `gatewayRefusals`. */
export function refusalLine({ method, code, message }) {
  const reason = String(message ?? "")
    .replace(/(["'`])(?:file:\/\/|~)?\/[^"'`\n]*\1/g, "$1<path>$1")
    .replace(/(^|[\s(=:])(?:file:\/\/|~)?\/[^\s"'`,;)]+/g, "$1<path>")
    .replace(/[\w-]{24,}/g, "<id>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  return `Gateway refused ${method} (${code}): ${reason || "no reason given"}`;
}

/** Calls `print(line)` for every refusal not marked retryable; returns the undo. */
export function onGatewayRefusal(print) {
  const listener = (refusal) => {
    if (refusal.code === "UNAVAILABLE" && refusal.retryable !== true)
      print(refusalLine(refusal));
  };
  subscribe(gatewayRefusals, listener);
  return () => unsubscribe(gatewayRefusals, listener);
}
