import { devicesCopy as copy } from "../../lib/i18n/messages/devices.js";
import { orderedDraft } from "./agent-device-access.js";
import { useOnly } from "./device-view.js";
import { prunedDraft, sameAccess } from "./session-device-access.js";

// The agents' grants on the Devices page (menu › Devices): which agents may use,
// reset and delete each device, and which may create devices. The page reads every
// agent's grant at once (GET /api/devices/agent-grants, live topic
// `devices.agent-grants`) and saves a changed agent through its own route (PUT
// /api/assistants/:id/devices), the one the agent's Access tab saves through: one
// grant, two places to set it. Coding sessions are not here; their grant belongs to
// the session (SessionDevicesDialog.jsx).
//
// The draft is `{ [agent id]: { devices: [{ deviceId, manage }], create } }`, each
// in the one order agent-device-access.js compares drafts in. Pure:
// tests/unit/agent-grants.test.js.

/** Whether `value` is the overview this build can show. */
export const validGrants = (value) =>
  !!value &&
  Array.isArray(value.agents) &&
  value.agents.every(
    (agent) =>
      typeof agent?.id === "string" &&
      typeof agent.name === "string" &&
      typeof agent.create === "boolean" &&
      Array.isArray(agent.devices),
  );

/** The draft of what the server reports. */
export const grantsDraft = (overview) =>
  Object.fromEntries(
    overview.agents.map((agent) => [
      agent.id,
      orderedDraft({ devices: agent.devices, create: agent.create }),
    ]),
  );

// The draft with agent `id`'s access replaced by `change(access)`.
const withAgent = (draft, id, change) =>
  draft[id] ? { ...draft, [id]: orderedDraft(change(draft[id])) } : draft;

// Whether agent `id` created `device` (it then has it without a grant).
const creatorOf = (device, id) =>
  device?.creator?.kind === "agent" && device.creator.id === id;

/**
 * The agents (`[{ id, name }]`) as GrantPicker entries for `device`: the agent that
 * created it is always allowed, with the reason as its note.
 */
export const deviceAgentEntries = (agents, device) =>
  agents.map((agent) => {
    const own = creatorOf(device, agent.id);
    return {
      id: agent.id,
      name: agent.name,
      locked: own,
      notes: own ? [copy.grants.own] : [],
    };
  });

/** The agents the draft lets use device `deviceId`, in the order of `agents`. */
export const deviceAgentIds = (draft, agents, deviceId) =>
  agents
    .filter((agent) =>
      draft[agent.id]?.devices.some((entry) => entry.deviceId === deviceId),
    )
    .map((agent) => agent.id);

/**
 * The draft with exactly the agents `ids` granted device `deviceId`: an agent that
 * keeps it keeps its "reset and delete", a new one starts without it.
 */
export function withDeviceAgents(draft, deviceId, ids) {
  const chosen = new Set(ids);
  let next = draft;
  for (const id of Object.keys(draft)) {
    const has = draft[id].devices.some((entry) => entry.deviceId === deviceId);
    if (has === chosen.has(id)) continue;
    next = withAgent(next, id, (access) => ({
      ...access,
      devices: has
        ? access.devices.filter((entry) => entry.deviceId !== deviceId)
        : [...access.devices, { deviceId, manage: false }],
    }));
  }
  return next;
}

/** The draft with agent `id`'s "reset and delete" of device `deviceId` switched. */
export const withDeviceManage = (draft, deviceId, id, manage) =>
  withAgent(draft, id, (access) => ({
    ...access,
    devices: access.devices.map((entry) =>
      entry.deviceId === deviceId ? { ...entry, manage } : entry,
    ),
  }));

/**
 * The "reset and delete" switches of `device`: one per agent the draft grants it to
 * that did not create it (its creator always manages it), in the order of `agents`.
 */
export const deviceManageRows = (draft, agents, device) =>
  agents
    // A phone, and a simulator AgentPier found, is for use only: nobody resets or
    // deletes it.
    .filter((agent) => !useOnly(device) && !creatorOf(device, agent.id))
    .map((agent) => ({
      id: agent.id,
      name: agent.name,
      entry: draft[agent.id]?.devices.find((item) => item.deviceId === device.id),
    }))
    .filter((row) => row.entry)
    .map(({ id, name, entry }) => ({ id, name, manage: entry.manage === true }));

/** The agents the draft lets create devices, in the order of `agents`. */
export const creatorIds = (draft, agents) =>
  agents.filter((agent) => draft[agent.id]?.create === true).map((agent) => agent.id);

/** The draft with exactly the agents `ids` allowed to create devices. */
export function withCreators(draft, ids) {
  const chosen = new Set(ids);
  let next = draft;
  for (const id of Object.keys(draft))
    if (draft[id].create !== chosen.has(id))
      next = withAgent(next, id, (access) => ({ ...access, create: chosen.has(id) }));
  return next;
}

/**
 * What a save sends: `[[agent id, access]]` for every agent whose access in `values`
 * differs from `base`, without devices that are gone meanwhile (`devices`: the
 * device list, `[{ id }]`).
 */
export const changedGrants = (values = {}, base = {}, devices = []) =>
  Object.entries(values)
    .filter(([id, access]) => !base[id] || !sameAccess(access, base[id]))
    .map(([id, access]) => [id, orderedDraft(prunedDraft(access, devices))]);

/** The save-chain step of the grants (`agentGrants` of the page's draft). */
export const grantsStep = ({ save, devices }) => ({
  id: "agentGrants",
  keys: ["agentGrants"],
  get label() {
    return copy.grants.step;
  },
  run: ({ values, base }) =>
    save(changedGrants(values.agentGrants, base.agentGrants, devices())),
});
