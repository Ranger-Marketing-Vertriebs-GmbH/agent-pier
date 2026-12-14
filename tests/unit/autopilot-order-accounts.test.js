import test from "node:test";
import assert from "node:assert/strict";
import { assertPipelineAccountsSignedIn } from "../../server/features/autopilot/order-accounts.js";

function services(states, { profiles, pipelines } = {}) {
  const probed = [];
  return {
    probed,
    accounts: {
      list: () => Object.keys(states).map((id) => ({ id, name: `Account ${id}` })),
    },
    accountAuthStatus: {
      async get(id) {
        probed.push(id);
        if (states[id] instanceof Error) throw states[id];
        return { state: states[id] };
      },
    },
    pipelineDefinitions: {
      listProfiles: ({ enabledOnly }) =>
        (
          profiles ?? [
            { id: "build", enabled: true, config: { accountId: "a" } },
            { id: "review", enabled: true, config: { accountId: "b" } },
          ]
        ).filter((profile) => !enabledOnly || profile.enabled),
      listPipelines: () =>
        pipelines ?? [
          {
            graph: {
              nodes: [
                { id: "one", kind: "profile", profileId: "build" },
                {
                  id: "two",
                  kind: "parallel",
                  members: [{ id: "m", profileId: "review" }],
                },
              ],
            },
          },
        ],
    },
  };
}

test("a signed-out account of a used task profile refuses, by name", async () => {
  await assert.rejects(
    assertPipelineAccountsSignedIn(
      services({ a: "authenticated", b: "unauthenticated" }),
    ),
    (error) =>
      error.status === 409 &&
      error.code === "AUTOPILOT_ACCOUNTS_SIGNED_OUT" &&
      error.message.includes("Account b") &&
      !error.message.includes("Account a"),
  );
});

test("an unknown, unsupported or failed status never refuses", async () => {
  await assertPipelineAccountsSignedIn(services({ a: "unknown", b: "unsupported" }));
  await assertPipelineAccountsSignedIn(
    services({ a: new Error("probe"), b: "authenticated" }),
  );
});

test("only accounts of enabled profiles that a pipeline uses are asked", async () => {
  const s = services(
    { a: "authenticated", b: "unauthenticated", c: "unauthenticated" },
    {
      profiles: [
        { id: "build", enabled: true, config: { accountId: "a" } },
        // Disabled, not used by a pipeline, and on a connection instead of an account.
        { id: "review", enabled: false, config: { accountId: "b" } },
        { id: "spare", enabled: true, config: { accountId: "c" } },
        { id: "keyed", enabled: true, config: { providerConnectionId: "paid" } },
      ],
      pipelines: [
        {
          graph: {
            nodes: [
              { id: "one", kind: "profile", profileId: "build" },
              { id: "two", kind: "profile", profileId: "review" },
              { id: "three", kind: "profile", profileId: "keyed" },
            ],
          },
        },
      ],
    },
  );
  await assertPipelineAccountsSignedIn(s);
  assert.deepEqual(s.probed, ["a"]);
});

test("one pipeline whose accounts are all signed in is enough", async () => {
  const profiles = [
    { id: "build", enabled: true, config: { accountId: "a" } },
    { id: "review", enabled: true, config: { accountId: "b" } },
  ];
  const stage = (profileId) => ({
    graph: { nodes: [{ id: "one", kind: "profile", profileId }] },
  });
  // The bundled pipeline sits on a CLI nobody signed in; the owner's own one works.
  await assertPipelineAccountsSignedIn(
    services(
      { a: "authenticated", b: "unauthenticated" },
      { profiles, pipelines: [stage("review"), stage("build")] },
    ),
  );
  await assert.rejects(
    assertPipelineAccountsSignedIn(
      services(
        { a: "unauthenticated", b: "unauthenticated" },
        { profiles, pipelines: [stage("review"), stage("build")] },
      ),
    ),
    (error) => error.message.includes("Account a") && error.message.includes("Account b"),
  );
});

test("a signed-out local account is named without the server's language", async () => {
  const s = services({ a: "unauthenticated", b: "authenticated" });
  s.accounts.list = () => [
    {
      id: "a",
      name: "Claude Code · Lokal",
      nameKey: "accounts.localAccountName",
      nameArgs: ["Claude Code"],
    },
    { id: "b", name: "Review" },
  ];
  await assert.rejects(assertPipelineAccountsSignedIn(s), (error) => {
    assert.match(error.message, /Claude Code/);
    assert.doesNotMatch(error.message, /Lokal/);
    return true;
  });
});
