/**
 * A version a fixture CLI may report for `tool` when the test is not about versions:
 * at or above every minimum, and for OpenCode below OpenCode 2, which AgentPier
 * refuses (server/features/tools/cli-version.js).
 */
export const fixtureCliVersion = (tool) => (tool === "opencode" ? "1.99.0" : "2.2.0");
