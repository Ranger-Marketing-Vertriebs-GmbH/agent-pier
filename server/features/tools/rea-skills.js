import fs from "node:fs";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { logFailure } from "../mcp-packages/package-install-job.js";

// The skill REA's npm package ships for the coding CLIs (AGENTPIER-104).
export const reaSkill = "reverse-engineer-anything";

// Appended to the copy's SKILL.md: the skill reaches every coding CLI, REA's tools only
// the sessions granted REA (session-tools.js).
export const reaGrantNote =
  "If the REA tools are missing in this session, ask the owner to grant REA for it under Reload & resume (or New session › Extensions).";

function hasGrantNote(folder) {
  try {
    return fs.readFileSync(path.join(folder, "SKILL.md"), "utf8").includes(reaGrantNote);
  } catch {
    // Gone or unreadable: the sync settles it.
    return false;
  }
}

/** REA's skill `pack` with the grant note at the end of its SKILL.md; others as they are. */
export function withGrantNote(pack) {
  if (pack?.name !== reaSkill) return pack;
  return {
    ...pack,
    files: pack.files.map(([name, data, mode]) => {
      if (name !== "SKILL.md") return [name, data, mode];
      const text = Buffer.from(data).toString("utf8");
      if (text.includes(reaGrantNote)) return [name, data, mode];
      const note = `${text.endsWith("\n") ? "" : "\n"}\n${reaGrantNote}\n`;
      return [name, Buffer.from(text + note), mode];
    }),
  };
}

/**
 * Keeps REA's skill beside REA itself: one package-owned copy in the skill profile of
 * every coding CLI, as any of them can be granted REA per session (session-tools.js).
 * A profile with the owner's own folder of that name (409) keeps it; an owned copy the
 * owner changed is only forgotten when its profile goes (PackageSkills#settle). Never
 * throws.
 */
export async function syncReaSkills({ serverId, packageSkills, extensions }) {
  if (!serverId || !packageSkills) return;
  const targets = extensions.skillProfiles();
  const owned = packageSkills.owned(serverId).filter((item) => item.name === reaSkill);
  for (const profile of targets) {
    if (owned.some((item) => item.accountId === profile.id)) continue;
    try {
      await packageSkills.install(serverId, {
        profileId: profile.id,
        names: [reaSkill],
        confirmInstall: true,
      });
    } catch (error) {
      // The owner's own folder of that name wins and is never retried. Anything else
      // (a busy package, a missing install) is logged; the next sync (a binding
      // change, REA's next job or server start) tries again.
      if (error?.message !== serverMessages.extensions.skillDirectoryAlreadyExists)
        logFailure(
          "copy REA's skill into a CLI profile (retried at the next sync)",
          error,
        );
    }
  }
  // Copies made before the grant note: the package's own update path rewrites them.
  if (owned.some((item) => !hasGrantNote(item.path)))
    await packageSkills
      .sync(serverId)
      .catch((error) => logFailure("add the grant note to REA's skill copies", error));
  const bound = new Set(targets.map((profile) => profile.id));
  for (const item of owned)
    if (!bound.has(item.accountId))
      packageSkills.settle(item, () =>
        extensions.removeSkill(item.accountId, item.id, { verify: true }),
      );
}
