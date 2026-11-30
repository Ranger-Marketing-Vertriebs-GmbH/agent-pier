// Per bridge Mac: simulators AgentPier created there, and simulators it knows that
// run at once (constants in stage 2; the bridge keeps the same limits itself). Pure
// data, so the web app shows the same numbers (web/features/devices/bridges/).
export const SIMULATOR_LIMITS = Object.freeze({ created: 5, running: 3 });
