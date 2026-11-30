import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_TEAMS,
  paidTeams,
  teamProblem,
  teamsOf,
  xcodeTeams,
} from "../../server/features/device-bridges/client/ios/teams.js";
import { TEAM, fakeXcode } from "../helpers/fake-xcode.js";

// The Apple teams of Xcode's accounts on a bridge Mac (client/ios/teams.js), from
// the defaults key Xcode 26.6 keeps them in.
const FREE = { id: "FREE000001", name: "Test Person (Personal Team)", free: true };
const COMPANY = { id: "COMP000002", name: "Example GmbH" };

test("only paid teams are reported; a free team alone gives XCODE_NO_ACCOUNT, with TEAM_FREE when set", async (t) => {
  const fake = fakeXcode(t, { teams: [FREE, TEAM, COMPANY] });
  const teams = await xcodeTeams({ env: fake.env });
  assert.deepEqual(teams, [FREE, { ...TEAM, free: false }, { ...COMPANY, free: false }]);
  assert.deepEqual(paidTeams(teams), [TEAM, COMPANY]);
  // Only the key is asked for, never the whole domain (the account emails).
  const [read] = fake.calls().filter((call) => call.tool === "defaults");
  assert.deepEqual(read.argv, [
    "read",
    "com.apple.dt.Xcode",
    "IDEProvisioningTeamByIdentifier",
  ]);

  fake.setTeams([FREE]);
  const onlyFree = await xcodeTeams({ env: fake.env });
  assert.deepEqual(paidTeams(onlyFree), []);
  assert.equal(teamProblem(onlyFree, null), "XCODE_NO_ACCOUNT");
  assert.equal(teamProblem(onlyFree, FREE.id), "TEAM_FREE");
  assert.equal(teamProblem(onlyFree, TEAM.id), "XCODE_NO_ACCOUNT");
});

test("a team problem names what the owner has to do", () => {
  const teams = teamsOf({
    a: [{ teamID: TEAM.id, teamName: TEAM.name, isFreeProvisioningTeam: 0 }],
  });
  assert.equal(teamProblem(teams, TEAM.id), null);
  assert.equal(teamProblem(teams, null), "TEAM_NOT_SET");
  assert.equal(teamProblem(teams, "ZZZZZ99999"), "TEAM_UNKNOWN");
  assert.equal(teamProblem([], null), "XCODE_NO_ACCOUNT");
});

test("no account is no team; a read that fails is null (unknown), never a throw", async (t) => {
  const fake = fakeXcode(t);
  // The key does not exist: Xcode has no account.
  assert.deepEqual(await xcodeTeams({ env: fake.env }), []);
  const garbage = async (file) =>
    file.endsWith("defaults")
      ? { code: 0, stdout: "{ broken", stderr: "" }
      : { code: 1, stdout: "", stderr: "Property List error" };
  assert.equal(await xcodeTeams({ run: garbage, env: {} }), null);
  const timedOut = async () => ({ code: -1, stdout: "", stderr: "" });
  assert.equal(await xcodeTeams({ run: timedOut, env: {} }), null);
  const otherError = async () => ({ code: 1, stdout: "", stderr: "cfprefsd went away" });
  assert.equal(await xcodeTeams({ run: otherError, env: {} }), null);
  const throwing = async () => {
    throw new Error("spawn failed");
  };
  assert.equal(await xcodeTeams({ run: throwing, env: {} }), null);
});

test("teams are read from the old plist text `defaults read` prints, deduplicated and bounded", () => {
  // plutil turns `isFreeProvisioningTeam = 0;` into the string "0".
  const teams = teamsOf({
    "ACCOUNT-1": [
      { isFreeProvisioningTeam: "1", teamID: TEAM.id, teamName: "Old free copy" },
      { isFreeProvisioningTeam: "0", teamID: "lowercase0", teamName: "Bad id" },
      null,
    ],
    "ACCOUNT-2": [
      { isFreeProvisioningTeam: "0", teamID: TEAM.id, teamName: "Test\nPerson" },
      ...Array.from({ length: 20 }, (_, index) => ({
        isFreeProvisioningTeam: 0,
        teamID: `TEAM${String(index).padStart(6, "0")}`,
        teamName: "n".repeat(100),
      })),
    ],
    broken: "not a list",
  });
  // The paid entry of a team wins over a free one of the same id.
  assert.deepEqual(teams[0], { id: TEAM.id, name: "TestPerson", free: false });
  assert.equal(teams.length, 21);
  assert.equal(paidTeams(teams).length, MAX_TEAMS);
  assert.ok(teams.every((team) => team.name.length <= 60));
  assert.deepEqual(teamsOf(null), []);
  assert.deepEqual(teamsOf([1, 2]), []);
});

test("a team counts as paid only when Xcode says explicitly it is not free", () => {
  const teams = teamsOf({
    a: [
      { teamID: "PAID000001", teamName: "Zero", isFreeProvisioningTeam: 0 },
      { teamID: "PAID000002", teamName: "Text", isFreeProvisioningTeam: "0" },
      { teamID: "PAID000003", teamName: "False", isFreeProvisioningTeam: false },
      { teamID: "UNKN000001", teamName: "Missing" },
      { teamID: "UNKN000002", teamName: "Odd", isFreeProvisioningTeam: "no" },
      { teamID: "UNKN000003", teamName: "Two", isFreeProvisioningTeam: 2 },
      { teamID: "UNKN000004", teamName: "Null", isFreeProvisioningTeam: null },
    ],
  });
  assert.deepEqual(
    paidTeams(teams).map((team) => team.id),
    ["PAID000001", "PAID000002", "PAID000003"],
  );
});
