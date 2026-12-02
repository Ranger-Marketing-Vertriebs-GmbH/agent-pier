import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Whether `file` exists within `timeoutMs`. An approved command can outlive its turn
 * under load (OpenClaw moves a slow exec to the background), so a contract that
 * checks a command's side effect right after the turn waits for it briefly.
 */
export async function appears(file, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file)) {
    if (Date.now() >= deadline) return false;
    await delay(100);
  }
  return true;
}
