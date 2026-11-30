import { runTool, xcodeTools } from "./simctl.js";

/*
 * The Apple teams of the accounts signed in to Xcode on this Mac, which the bridge
 * may sign its iPhone UI driver with.
 *
 * - Xcode keeps them in its defaults under IDEProvisioningTeamByIdentifier:
 *   `{ <account id>: [{ isFreeProvisioningTeam: 0 | 1, teamID, teamName,
 *   teamType }] }` (Xcode 26.6). Only that key is read (`defaults read
 *   com.apple.dt.Xcode <key>`, through `plutil -convert json`), never the whole
 *   domain: the account emails sit beside it and never pass through the bridge.
 * - `xcodeTeams()` never throws: a missing key is no team, a read that fails is
 *   null (unknown), so a moment's failure never looks like a signed-out account.
 * - Only paid teams can sign for a real iPhone for longer than a week, so the
 *   bridge offers and accepts only those (`paidTeams`), at most MAX_TEAMS. A free
 *   ("Personal Team") one is never offered and never accepted.
 * - Nothing here is logged: a team name may be a person's name, and is shown only
 *   where the owner sees their own teams.
 */
export const TEAMS_KEY = "IDEProvisioningTeamByIdentifier";
export const TEAM_ID = /^[A-Z0-9]{10}$/;
export const MAX_TEAMS = 10;
const READ_TIMEOUT_MS = 10_000;
const MAX_NAME = 60;

const isTeamId = (value) => typeof value === "string" && TEAM_ID.test(value);
// Paid only when Xcode says so explicitly; anything else counts as free.
const free = (value) => !(value === 0 || value === "0" || value === false);
const name = (value) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, MAX_NAME)
    : "";

/** `[{ id, name, free }]` of the key's value; a team in two accounts once, paid first. */
export function teamsOf(value) {
  const teams = new Map();
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  for (const list of Object.values(value))
    for (const entry of Array.isArray(list) ? list : []) {
      if (!isTeamId(entry?.teamID)) continue;
      const team = {
        id: entry.teamID,
        name: name(entry.teamName),
        free: free(entry.isFreeProvisioningTeam),
      };
      const known = teams.get(team.id);
      if (!known || (known.free && !team.free)) teams.set(team.id, team);
    }
  return [...teams.values()];
}

/**
 * The teams Xcode lists on this Mac: [] when its defaults have no teams key (no
 * account), null when they could not be read (a timeout, an error, an answer that
 * is no property list), which callers take as "unknown", never as "no team".
 */
export async function xcodeTeams({ run = runTool, env = process.env } = {}) {
  try {
    const tools = xcodeTools(env);
    const read = await run(tools.defaults, ["read", "com.apple.dt.Xcode", TEAMS_KEY], {
      env,
      timeoutMs: READ_TIMEOUT_MS,
    });
    if (read.code === 1 && /does not exist/.test(read.stderr)) return [];
    if (read.code !== 0) return null;
    // `defaults read` prints the old plist text format, which plutil reads.
    const json = await run(tools.plutil, ["-convert", "json", "-o", "-", "-"], {
      env,
      input: read.stdout,
      timeoutMs: READ_TIMEOUT_MS,
    });
    if (json.code !== 0) return null;
    return teamsOf(JSON.parse(json.stdout));
  } catch {
    return null;
  }
}

/** The paid ones of `teams` as the capability names them: `[{ id, name }]`. */
export const paidTeams = (teams) =>
  teams
    .filter((team) => !team.free)
    .slice(0, MAX_TEAMS)
    .map(({ id, name: teamName }) => ({ id, name: teamName }));

/**
 * Why `teams` and the chosen team `id` (null: none) cannot sign, or null:
 * XCODE_NO_ACCOUNT (Xcode lists no paid team, and the chosen one is not a free
 * one it lists), TEAM_FREE, TEAM_UNKNOWN (Xcode does not list it) or
 * TEAM_NOT_SET.
 */
export function teamProblem(teams, id) {
  const chosen = id ? teams.find((team) => team.id === id) : null;
  if (chosen?.free) return "TEAM_FREE";
  if (chosen) return null;
  if (!teams.some((team) => !team.free)) return "XCODE_NO_ACCOUNT";
  return id ? "TEAM_UNKNOWN" : "TEAM_NOT_SET";
}
