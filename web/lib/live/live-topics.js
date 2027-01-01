// The live topics the browser knows (server/features/live/live-hub.js serves them):
// how a frame is applied (`rows`: ChatSync rows rebuilt with applyListSync, `state`:
// the whole value, `signal`: only `changed`, the caller names the route to read), the
// REST route that answers the same data for `stale` and the fallback, the fallback's
// poll interval, the `sections` a topic's value adds from routes of their own, whether
// the parameter may be left out (`optionalParam`) or a signal
// topic needs one (`paramRequired`), and whether the server samples the topic (then a
// hidden tab unsubscribes it at once). Pure: the Node test stub imports it.
const session = (suffix) => (id) => `/sessions/${encodeURIComponent(id)}/${suffix}`;
const under = (base) => (id) => `${base}/${encodeURIComponent(id)}`;
// `<projectId|*>:<status|*>`: page 1 of the run list with those filters, as slim
// list views.
const runList = (param) => {
  const split = param.indexOf(":");
  const projectId = param.slice(0, split),
    status = param.slice(split + 1);
  return `/pipeline-runs?${new URLSearchParams({
    view: "list",
    page: "1",
    ...(projectId && projectId !== "*" ? { projectId } : {}),
    ...(status && status !== "*" ? { status } : {}),
  })}`;
};

// A mod's topic `mod.<id>.<name>` (server/features/mods/mod-live-topics.js): the id
// and name follow the live hub's topic-name rules, so an id the hub refuses has none.
const MOD_TOPIC = /^mod\.([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.([a-z][a-zA-Z0-9]{0,30})$/;

export const liveTopics = Object.freeze({
  state: Object.freeze({ mode: "rows", path: () => "/state", interval: 3000 }),
  "session.requests": Object.freeze({
    mode: "state",
    path: session("requests"),
    interval: 1500,
    sampled: true,
  }),
  "session.models": Object.freeze({
    mode: "state",
    path: session("models"),
    interval: 3000,
    sampled: true,
  }),
  inbox: Object.freeze({ mode: "state", path: () => "/inbox", interval: 5000 }),
  // The accounts' plan limits (server/features/accounts/plan-limits-topic.js), owner
  // only; the server asks the CLIs on its own timer and pushes what it read.
  "accounts.limits": Object.freeze({
    mode: "state",
    path: () => "/accounts/limits",
    interval: 30000,
  }),
  // The open previews of sessions and agents (server/features/previews/live-topics.js).
  previews: Object.freeze({ mode: "state", path: () => "/previews", interval: 5000 }),
  // Android devices and the installation of their SDK
  // (server/features/devices/live-topics.js).
  // The owner's browsers for coding sessions and the host's browser app
  // (server/features/browsers/live-topics.js).
  browsers: Object.freeze({ mode: "state", path: () => "/browsers", interval: 5000 }),
  devices: Object.freeze({ mode: "state", path: () => "/devices", interval: 5000 }),
  "devices.installation": Object.freeze({
    mode: "state",
    path: () => "/devices/installation",
    interval: 5000,
  }),
  // A session's or run's review comments (server/features/changes/live-topics.js).
  "session.review": Object.freeze({
    mode: "state",
    path: session("review-comments"),
    interval: 30000,
  }),
  "pipeline.review": Object.freeze({
    mode: "state",
    path: (id) => `/pipeline-runs/${encodeURIComponent(id)}/review-comments`,
    interval: 30000,
  }),
  // A session's working-tree changes, sampled every 60 s and at native activity.
  "session.changes": Object.freeze({
    mode: "state",
    path: session("changes"),
    interval: 60000,
    sampled: true,
  }),
  // The SSH key vault's state (server/features/ssh/vault-status.js), pushed per change.
  "ssh.vault": Object.freeze({
    mode: "state",
    path: () => "/ssh-vault",
    interval: 30000,
  }),
  // The owner's split views (server/features/views/live-topics.js), pushed per write.
  views: Object.freeze({ mode: "state", path: () => "/views", interval: 30000 }),
  // The mods and their status (server/features/mods/live-topics.js), owner only.
  mods: Object.freeze({ mode: "state", path: () => "/mods", interval: 30000 }),
  // The owner's ticket sources (server/features/tickets/live-topics.js): the Plane
  // connections, and one project's source links and start records. The remote ticket
  // list is no topic; the Tickets tab reads it on open and on Refresh.
  "autopilot.orders.changed": Object.freeze({
    mode: "signal",
    path: null,
    optionalParam: true,
    interval: 30000,
  }),
  "tickets.connections": Object.freeze({
    mode: "state",
    path: () => "/ticket-connections",
    interval: 30000,
  }),
  "tickets.project": Object.freeze({
    mode: "state",
    path: under("/tickets/projects"),
    interval: 30000,
  }),
  // The project's ticket sequence, pushed after every saved change of the queue.
  "tickets.queue": Object.freeze({
    mode: "state",
    path: (id) => `/tickets/projects/${encodeURIComponent(id)}/queue`,
    interval: 30000,
  }),
  // The project's label rules with their pickups and poll status, pushed per change.
  "tickets.rules": Object.freeze({
    mode: "state",
    path: (id) => `/tickets/projects/${encodeURIComponent(id)}/rules`,
    interval: 30000,
  }),
  // Craft Anything rebuilds (server/features/craft/live-topics.js): the list with the
  // defaults, accounts and stacks, and one rebuild (`{ rebuild }`), pushed per change.
  "craft.rebuilds": Object.freeze({
    mode: "state",
    path: () => "/craft/rebuilds",
    interval: 5000,
  }),
  "craft.rebuild": Object.freeze({
    mode: "state",
    path: under("/craft/rebuilds"),
    interval: 5000,
  }),
  "pipeline.active": Object.freeze({
    mode: "state",
    path: () => "/pipeline-active-runs",
    interval: 5000,
  }),
  "pipeline.run": Object.freeze({
    mode: "state",
    path: under("/pipeline-runs"),
    interval: 5000,
  }),
  "pipeline.queue": Object.freeze({
    mode: "state",
    path: under("/pipeline-queue"),
    interval: 3000,
  }),
  // A project's schedules, pushed on every change of them, of their runs and the queue.
  "pipeline.schedules": Object.freeze({
    mode: "state",
    path: under("/pipeline-schedules"),
    interval: 5000,
  }),
  // The pills' former poll; the counts change only with a run's status or project.
  "pipeline.counts": Object.freeze({
    mode: "state",
    path: (projectId) =>
      projectId
        ? `/pipeline-run-counts?${new URLSearchParams({ projectId })}`
        : "/pipeline-run-counts",
    optionalParam: true,
    interval: 30000,
  }),
  "pipeline.runs": Object.freeze({ mode: "state", path: runList, interval: 5000 }),
  // Later pages and other filters: `changed`, then one read of the caller's route.
  "pipeline.runs.changed": Object.freeze({
    mode: "signal",
    path: null,
    optionalParam: true,
    interval: 5000,
  }),
  // The menu-hint sources, at the start page's former poll. The server samples the
  // problems and the agent update status (every 60 s), not the summary.
  "settings.summary": Object.freeze({
    mode: "state",
    path: () => "/settings/summary",
    interval: 30000,
  }),
  "connections.problems": Object.freeze({
    mode: "state",
    path: () => "/connections/problems",
    interval: 30000,
    sampled: true,
  }),
  // The agent list (sidebar, agents page, settings) with the agent runtime's status,
  // which its own route answers: the value is `{...list, runtime}`.
  "agent.list": Object.freeze({
    mode: "rows",
    path: () => "/assistants",
    sections: Object.freeze({ runtime: () => "/assistant-runtime" }),
    interval: 5000,
  }),
  // An agent's details, at the settings' and chat's former polls. Actions and team
  // coding requests read the same route; the pushed coding requests carry the team
  // requests only (the hook filters both the same way). The channels route lists
  // every agent's channels; the pushed value only this agent's.
  "agent.actions": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/actions`,
    interval: 3000,
  }),
  "agent.coding-requests": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/actions`,
    interval: 3000,
  }),
  "agent.channels": Object.freeze({
    mode: "state",
    path: (_id) => "/assistant-channels",
    interval: 2000,
  }),
  // The Gateway's cron jobs are sampled by the server while a visible tab watches.
  "agent.reminders": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/reminders`,
    interval: 10000,
    sampled: true,
  }),
  // Like the reminders: pushed by every routine write and run result, sampled too.
  "agent.routines": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/routines`,
    interval: 10000,
    sampled: true,
  }),
  // Pushed by every pinboard write; files edited without a tool call are sampled by
  // the server while a visible tab watches.
  "agent.pinboard": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/pinboard`,
    interval: 30000,
    sampled: true,
  }),
  // An agent's tokens and cost today and over 7 and 30 days, and one chat's
  // (server/features/assistants/live-usage-topics.js): pushed after each finished
  // turn; the server samples them only while the runtime still computes its report.
  "agent.usage": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/usage`,
    interval: 60000,
  }),
  "agent.chat-usage": Object.freeze({
    mode: "state",
    path: (id) => `/assistant-conversations/${encodeURIComponent(id)}/usage`,
    interval: 60000,
  }),
  // The bot's state is sampled by the server while a visible tab watches.
  "agent.senders": Object.freeze({
    mode: "state",
    path: under("/assistant-telegram-senders"),
    interval: 5000,
    sampled: true,
  }),
  // The agent's plain ssh status, pushed by every change of its SSH agent.
  "agent.ssh-agent": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/ssh-agent`,
    interval: 30000,
  }),
  // The memory view's first page, pushed by every recorded Hermes night.
  "agent.memory": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/memory/files`,
    interval: 30000,
  }),
  // The always allowed commands, pushed by every decision and deletion.
  "agent.allowlist": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/shell-allowlist`,
    interval: 30000,
  }),
  // The pages of the agent's memory wiki, pushed when a turn ends a wiki tool call.
  "agent.wiki": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/wiki`,
    interval: 30000,
  }),
  "runtime.updates": Object.freeze({
    mode: "state",
    path: () => "/assistant-runtime/updates",
    interval: 30000,
    sampled: true,
  }),
  // The owner's semantic memory search: its state and each step of a model download
  // or an index rebuild, pushed by the service itself.
  "runtime.semantic-memory": Object.freeze({
    mode: "state",
    path: () => "/assistant-semantic-memory",
    interval: 5000,
  }),
  // The runtime list with each runtime's install state (ADR 0007), pushed by every
  // change of an optional runtime's switch; a running install or update is sampled.
  runtimes: Object.freeze({
    mode: "state",
    path: () => "/assistant-runtimes",
    interval: 30000,
    sampled: true,
  }),
  // An operations job; a running one is sampled (a release helper writes it).
  "job.operation": Object.freeze({
    mode: "state",
    path: under("/operations/jobs"),
    interval: 1500,
    sampled: true,
  }),
  // One tool's installation and the installer's `busy`, pushed on every job write.
  "job.tool": Object.freeze({
    mode: "state",
    path: (tool) => `/tool-installations?${new URLSearchParams({ tool })}`,
    interval: 1500,
  }),
  // The managed REA tool (`current`); a running job is sampled every second.
  "job.rea": Object.freeze({
    mode: "state",
    path: (_current) => "/rea",
    interval: 1000,
    sampled: true,
  }),
  // The managed Craft Anything tool (`current`), sampled like REA's.
  "job.craft-anything": Object.freeze({
    mode: "state",
    path: (_current) => "/craft-anything",
    interval: 1000,
    sampled: true,
  }),
  // A packaged MCP server's package and its last job, pushed on every job write.
  "job.mcp-package": Object.freeze({
    mode: "state",
    path: (id) => `/mcp-servers/${encodeURIComponent(id)}/package`,
    interval: 2000,
  }),
  // A CLI account's plugins (default catalog); start and end of a change are pushed.
  "job.plugins": Object.freeze({
    mode: "state",
    path: (id) => `/accounts/${encodeURIComponent(id)}/plugins`,
    interval: 2000,
  }),
  // A session's SSH hosts and tools; starting tools are sampled every 1.5 s.
  "job.ssh-tools": Object.freeze({
    mode: "state",
    path: session("ssh-accesses"),
    interval: 1500,
    sampled: true,
  }),
  // The latest ChatGPT sign-in of the agents (`current`), pushed on every change.
  "job.chatgpt-login": Object.freeze({
    mode: "state",
    path: (_current) => "/assistant-model-login/current",
    interval: 1000,
  }),
  // Whether and how a session can be reloaded; sampled every 1.5 s.
  "session.reload": Object.freeze({
    mode: "state",
    path: session("reload"),
    interval: 1500,
    sampled: true,
  }),
  // The agents a session may talk to (server/features/session-talk/live-topics.js),
  // pushed on every grant change and every change of the agents.
  "session.agent-access": Object.freeze({
    mode: "state",
    path: session("agent-accesses"),
    interval: 30000,
  }),
  // The Android devices a session may use
  // (server/features/devices/session-device-access.js), pushed on every assignment
  // and every change of a device.
  "session.devices": Object.freeze({
    mode: "state",
    path: session("devices"),
    interval: 5000,
  }),
  // The browsers a session may use (server/features/browsers/browser-views.js),
  // pushed on every assignment and every change of a browser.
  "session.browsers": Object.freeze({
    mode: "state",
    path: session("browsers"),
    interval: 5000,
  }),
  // Every agent's device grant for the Devices page
  // (server/features/devices/agent-device-access.js), pushed on every grant change
  // and every change of the agents.
  "devices.agent-grants": Object.freeze({
    mode: "state",
    path: () => "/devices/agent-grants",
    interval: 5000,
  }),
  // The paired device bridges and the open pairing codes
  // (server/features/device-bridges/live-topics.js), pushed on every claim, link,
  // rename, unpair and code expiry.
  "devices.bridges": Object.freeze({
    mode: "state",
    path: () => "/devices/bridges",
    interval: 5000,
  }),
  // The Android devices an agent may use
  // (server/features/devices/agent-device-access.js), pushed on every assignment and
  // every change of a device.
  "agent.devices": Object.freeze({
    mode: "state",
    path: (id) => `/assistants/${encodeURIComponent(id)}/devices`,
    interval: 5000,
  }),
  // A file scope's job envelopes (`global` or `session:<id>`), the first page of its
  // jobs, pushed on every job write. Entry and result pages stay REST: the explorer
  // reads them when a job's `updatedAt` changes.
  "files.jobs": Object.freeze({
    mode: "state",
    path: (scope) =>
      scope === "global"
        ? "/files/jobs"
        : `/sessions/${encodeURIComponent(scope.replace(/^session:/, ""))}/files/explorer/jobs`,
    interval: 1500,
  }),
  // An editor document's metadata (`file.meta:<token>`, the token from the metadata
  // route's X-File-Watch), pushed when the file changes. Its REST route depends on
  // the file scope, so the editor reads it itself (file-document-watch.js).
  "file.meta": Object.freeze({
    mode: "state",
    path: null,
    paramRequired: true,
    interval: 15000,
  }),
  // A session's chat deliveries: `changed`, then the chat reads its pending ones.
  "session.deliveries": Object.freeze({
    mode: "signal",
    path: null,
    paramRequired: true,
    interval: 2500,
  }),
  // An old release's session migration plan, sampled every 3 s.
  "operations.release-sessions": Object.freeze({
    mode: "state",
    path: (version) =>
      `/operations/releases/cleanup/${encodeURIComponent(version)}/sessions`,
    interval: 3000,
    sampled: true,
  }),
  "artifacts.usage": Object.freeze({
    mode: "state",
    path: () => "/artifacts/usage",
    interval: 5000,
  }),
  // The start page's load figures and the details dialog's, sampled by the server
  // every 5 s while a visible tab watches.
  "system.status": Object.freeze({
    mode: "state",
    path: () => "/system-status",
    interval: 5000,
    sampled: true,
  }),
  "system.status.details": Object.freeze({
    mode: "state",
    path: () => "/system-status/details",
    interval: 5000,
    sampled: true,
  }),
  // The Storage tab's cached cleanup summary; the server signals when it is measured.
  "system.cleanup.summary": Object.freeze({
    mode: "state",
    path: () => "/system-status/cleanup/summary",
    interval: 5000,
  }),
  // The list and search pages: `changed`, then one read of the caller's query.
  "artifacts.changed": Object.freeze({ mode: "signal", path: null, interval: 5000 }),
  // The AgentBus overview (bare) and a project's message log (`:<projectId>`):
  // `changed` when the queue, the peers or the AgentBus sessions change, then one read
  // of the caller's route; without the channel at the former 10 s poll.
  "agentbus.changed": Object.freeze({
    mode: "signal",
    path: null,
    optionalParam: true,
    interval: 10000,
  }),
  // The projects page's knowledge projects and repositories: `changed`, then one read
  // of each source. useLiveSignal reads nothing without the channel; the page reads
  // them again on a reload, as it did before the topic.
  "projects.changed": Object.freeze({ mode: "signal", path: null, interval: 30000 }),
  // A knowledge project's entries (server/features/memory/live-topics.js): `changed`,
  // then the Knowledge tab reads its entries page again.
  "memory.changed": Object.freeze({
    mode: "signal",
    path: null,
    paramRequired: true,
    interval: 30000,
  }),
  // The projects page's project groups: `changed`, then one read of
  // GET /api/project-groups.
  "project-groups.changed": Object.freeze({
    mode: "signal",
    path: null,
    interval: 30000,
  }),
  // A CLI account's sign-in state, sampled by the server every 30 s while a visible
  // tab watches.
  "account.auth": Object.freeze({
    mode: "state",
    path: (id) => `/accounts/${encodeURIComponent(id)}/auth-status`,
    interval: 30000,
    sampled: true,
  }),
  // The OpenCode 1 data copies listed with an account; pushed when one is made or
  // deleted.
  "account.opencodeCopies": Object.freeze({
    mode: "state",
    path: (id) => `/accounts/${encodeURIComponent(id)}/opencode-copies`,
    interval: 30000,
  }),
  // What sandboxed accounts of a CLI hold back from the shared extensions; pushed on
  // AgentPier's writes and sampled by the server, as a CLI writes its files itself.
  "account.heldExtensions": Object.freeze({
    mode: "state",
    path: (id) => `/accounts/${encodeURIComponent(id)}/extensions/held`,
    interval: 30000,
    sampled: true,
  }),
  // A restricted user's app (server live-me-topics.js): each value is what her own
  // /api/me route answers.
  "me.agents": Object.freeze({ mode: "state", path: () => "/me/agents", interval: 5000 }),
  "me.account": Object.freeze({ mode: "state", path: () => "/me", interval: 30000 }),
  "me.approvals": Object.freeze({
    mode: "state",
    path: () => "/me/approvals",
    interval: 5000,
  }),
  "me.chats": Object.freeze({
    mode: "state",
    path: (id) => `/me/agents/${encodeURIComponent(id)}/chats`,
    interval: 5000,
  }),
  "me.telegram": Object.freeze({
    mode: "state",
    path: (id) => `/me/agents/${encodeURIComponent(id)}/telegram`,
    interval: 5000,
  }),
  // Her reminders' cron jobs are sampled by the server while a visible tab watches.
  "me.reminders": Object.freeze({
    mode: "state",
    path: (id) => `/me/agents/${encodeURIComponent(id)}/reminders`,
    interval: 10000,
    sampled: true,
  }),
});

/**
 * The registry entry of `topicId` ("name" or "name:param", split at the first ":"),
 * or null for an unknown name or a parameter the topic does not take or needs. A
 * signal topic's `path` is null.
 */
export function topicInfo(topicId) {
  if (typeof topicId !== "string") return null;
  const modTopic = MOD_TOPIC.exec(topicId);
  if (modTopic)
    return {
      name: topicId,
      param: undefined,
      mode: "state",
      path: () => `/mods/${modTopic[1]}/live/${modTopic[2]}`,
      interval: 30000,
      sampled: false,
      sections: null,
    };
  const split = topicId.indexOf(":");
  const name = split < 0 ? topicId : topicId.slice(0, split);
  const param = split < 0 ? undefined : topicId.slice(split + 1);
  if (!Object.hasOwn(liveTopics, name)) return null;
  const {
    mode,
    path = null,
    interval,
    sampled = false,
    sections = null,
    optionalParam = false,
    paramRequired = false,
  } = liveTopics[name];
  if (param === "") return null;
  const takesParam = paramRequired || path?.length > 0;
  if (!optionalParam && (takesParam ? !param : param !== undefined)) return null;
  return { name, param, mode, path, interval, sampled, sections };
}

/**
 * A topic's value over REST: `read(path)` of its route and, for each of `sections`
 * (topicInfo), that section's route added under its name. One failed read fails all.
 */
export async function readTopicValue(path, sections, read, param) {
  const named = Object.entries(sections || {});
  const [value, ...parts] = await Promise.all([
    read(path),
    ...named.map(([, route]) => read(route(param))),
  ]);
  if (!named.length) return value;
  return { ...value, ...Object.fromEntries(named.map(([name], i) => [name, parts[i]])) };
}
