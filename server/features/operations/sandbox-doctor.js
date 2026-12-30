import fs from "node:fs";
import path from "node:path";

/** One warning per running session whose nono could not keep its folders in place. */
export function sandboxSessionChecks(dataDir) {
  const directory = path.join(dataDir, "sessions");
  let names;
  try {
    names = fs.readdirSync(directory);
  } catch {
    return [];
  }
  const checks = [];
  for (const name of names.filter((n) => /^[^.]+\.json$/.test(n)).sort()) {
    let session;
    try {
      session = JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"));
    } catch {
      continue;
    }
    if (session?.status !== "running" || session.sandbox?.pinned !== false) continue;
    checks.push({
      id: `sandbox-session.${session.id}`,
      status: "warn",
      summary: "The installed nono cannot keep this session's folders in place.",
      summaryId: ["sandboxNotPinned"],
      subject: String(session.name ?? session.id),
      remedy: "Update nono, then reload the session.",
      remedyId: "sandboxNotPinned",
    });
  }
  return checks;
}
