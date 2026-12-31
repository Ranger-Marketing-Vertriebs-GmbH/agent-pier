// Start page system status answers for browser fixtures that refuse unknown requests.
const GB = 1024 ** 3;
// Two runs a 10-minute gap apart: nobody looked meanwhile.
function history(now = Date.now()) {
  return [
    ...Array.from({ length: 10 }, (_, index) => ({
      t: now - 20 * 60_000 - (9 - index) * 60_000,
      cpu: 10 + index,
      memory: 60,
      agentCpu: 1,
    })),
    ...Array.from({ length: 20 }, (_, index) => ({
      t: now - (19 - index) * 30_000,
      cpu: 20 + index,
      memory: 70 + index / 4,
      agentCpu: 2,
    })),
  ];
}
export function summary({ freePercent = 40, diskLow = false } = {}) {
  return {
    // The start page's per-session figures and its sparklines' points.
    sessions: [],
    history: history(),
    sampledAt: new Date().toISOString(),
    cpu: { percent: 34, cores: 12, load: [4.68, 5.61, 6.17] },
    memory: { totalBytes: 48 * GB, usedBytes: 36 * GB, percent: 75 },
    disk: {
      totalBytes: 500 * GB,
      freeBytes: 5 * freePercent * GB,
      usedBytes: (500 - 5 * freePercent) * GB,
      freePercent,
    },
    agentPier: { cpuPercent: 2.5, memoryBytes: 3 * GB },
    warning: { diskLow, thresholdPercent: 10 },
  };
}
export function details(options) {
  const now = Date.now();
  return {
    ...summary(options),
    host: { platform: "darwin" },
    processes: [
      { kind: "server", processes: 3, memoryBytes: 0.2 * GB, cpuPercent: 0.4 },
      { kind: "gateway", processes: 2, memoryBytes: 0.8 * GB, cpuPercent: 1.1 },
      {
        kind: "session",
        id: "s1",
        name: "Fix the login flow",
        tool: "claude",
        project: "agent-pier",
        processes: 4,
        memoryBytes: 2 * GB,
        cpuPercent: 1,
      },
      {
        kind: "session",
        id: "s2",
        name: "Kanji quiz",
        tool: "codex",
        project: "japanese",
        processes: 3,
        memoryBytes: 0.3 * GB,
        cpuPercent: 1.6,
      },
      {
        kind: "session",
        id: "s3",
        name: "Shell",
        tool: "shell",
        project: "",
        processes: 1,
        memoryBytes: 0.01 * GB,
        cpuPercent: 0,
      },
    ],
    history: history(now),
    areas: {
      state: "ready",
      computedAt: new Date(now - 60_000).toISOString(),
      partial: false,
      totalBytes: 15 * GB,
      areas: [
        { id: "profiles", bytes: 12 * GB },
        { id: "clis", bytes: GB },
        { id: "backups", bytes: 0.6 * GB },
        { id: "agentWorkspaces", bytes: 0.5 * GB },
        { id: "tools", bytes: 0.4 * GB },
        { id: "runtimes", bytes: 0.3 * GB },
        { id: "chatAttachments", bytes: 0.2 * GB },
        { id: "agentAttachments", bytes: 0.1 * GB },
        { id: "logs", bytes: 0.05 * GB },
        { id: "other", bytes: 0.9 * GB },
      ],
    },
  };
}

/** GET /system-status/cleanup/summary: "pending" and "failed" carry no sizes. */
export function cleanupSummary(state = "ready") {
  if (state === "pending" || state === "failed") return { state };
  return {
    state,
    computedAt: new Date(Date.now() - 30_000).toISOString(),
    groups: {
      updateBackups: {
        bytes: 0.5 * GB,
        count: 2,
        blocked: false,
        atLeast: false,
        oldestAt: "2026-09-01T10:00:00.000Z",
      },
      transcripts: { bytes: 2 * GB, count: 41, olderThanDays: 90, profiles: 2 },
      dependencies: { bytes: 0.25 * GB, count: 4, agents: 2, atLeast: true },
    },
  };
}

/** GET /accounts/limits without an account that has plan limits. */
export const noPlanLimits = Object.freeze({ refreshing: false, accounts: [] });

/**
 * The answer for a system status API path or for the plan limits, which every start
 * page reads as well; undefined for any other path.
 */
export function systemStatusAnswer(path) {
  if (path === "/api/accounts/limits") return noPlanLimits;
  if (path === "/api/system-status") return summary();
  if (path === "/api/system-status/details") return details();
  if (path === "/api/system-status/cleanup/summary") return cleanupSummary();
}
