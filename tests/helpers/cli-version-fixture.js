import { cliDefinition } from "../../server/features/clis/catalog.js";

/**
 * A version a fixture CLI may report for `tool` when the test is not about versions:
 * at or above every minimum.
 */
export const fixtureCliVersion = (tool) =>
  tool === "opencode" ? cliDefinition(tool).minVersion : "2.2.0";
