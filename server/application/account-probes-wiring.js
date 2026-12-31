import { AccountAuthStatus } from "../features/accounts/auth-status.js";
import { AccountPlanLimits } from "../features/accounts/plan-limits.js";

/**
 * What AgentPier asks the coding CLIs about their accounts: the sign-in state and the
 * plan limits. `config.planLimits === false` (test fixtures) never asks for limits; an
 * object replaces the clock and timers.
 */
export function wireAccountProbes(services, config) {
  const { accounts } = services;
  const tools = () => services.tools();
  services.accountAuthStatus = new AccountAuthStatus({
    accounts,
    tools,
    home: config.home,
  });
  services.planLimits = new AccountPlanLimits({
    accounts,
    authStatus: services.accountAuthStatus,
    tools,
    dataDir: config.dataDir,
    signingIn: async (id) =>
      (await services.sessions.list()).some(
        ({ accountId, purpose, status }) =>
          accountId === id && purpose === "login" && status === "running",
      ),
    enabled: config.planLimits !== false,
    ...config.planLimits,
  });
}
