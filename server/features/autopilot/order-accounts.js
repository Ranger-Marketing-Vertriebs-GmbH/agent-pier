import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { stageProfiles } from "../pipelines/graph-validation.js";

/**
 * Refuses while no pipeline could run: every pipeline has a stage whose task profile
 * runs on an account that is not signed in. A pipeline nobody uses (the bundled ones
 * on a CLI the owner never signed in) must not block the ones that work, so one
 * runnable pipeline is enough. Only a CLI that reports itself signed out counts; an
 * unknown or unsupported status never refuses.
 */
export async function assertPipelineAccountsSignedIn(services) {
  const definitions = services.pipelineDefinitions;
  const profiles = new Map(
    definitions
      .listProfiles({ enabledOnly: true })
      .map((profile) => [profile.id, profile.config?.accountId]),
  );
  // Per pipeline, the accounts of its stages.
  const pipelines = definitions.listPipelines().map((pipeline) =>
    stageProfiles(pipeline.graph)
      .map((node) => profiles.get(node.profileId))
      .filter(Boolean),
  );
  const ids = new Set(pipelines.flat());
  const accounts = services.accounts.list().filter((account) => ids.has(account.id));
  const states = await Promise.all(
    accounts.map((account) =>
      services.accountAuthStatus.get(account.id).catch(() => ({ state: "unknown" })),
    ),
  );
  const signedOut = accounts.filter((_, i) => states[i]?.state === "unauthenticated");
  const out = new Set(signedOut.map((account) => account.id));
  if (!out.size || pipelines.some((stages) => !stages.some((id) => out.has(id)))) return;
  throw Object.assign(
    problem(
      serverMessages.autopilot.accountsSignedOut(
        // A built-in local account is named in the language of the server; the name
        // of the CLI reads the same in every language of the browser.
        signedOut.map((account) => account.nameArgs?.[0] ?? account.name).join(", "),
      ),
      409,
    ),
    { code: "AUTOPILOT_ACCOUNTS_SIGNED_OUT" },
  );
}
