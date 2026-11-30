import React, { useId } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GrantPicker from "../../components/GrantPicker.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow, { ToggleRow, unknownValue } from "../../components/ListRow.jsx";
import { devicesCopy } from "../../lib/i18n/messages/devices.js";
import {
  creatorIds,
  deviceAgentEntries,
  deviceAgentIds,
  deviceManageRows,
  withCreators,
  withDeviceAgents,
  withDeviceManage,
} from "./agent-grants.js";
import "./device-grants.css";

export const agentCreatorsSection = "devices-agents";

/**
 * "Agents may create devices" at the top of the Devices page: the agents allowed to
 * create devices, edited in the page's draft (`draft`: agent-grants.js, `onChange`
 * hands on the next one) and saved with its bar. `grants` is useAgentGrants.
 */
export function AgentCreators({ grants, draft, onChange, disabled }) {
  const { grants: copy } = devicesCopy;
  const id = useId();
  const agents = grants.overview?.agents ?? [];
  return (
    <section id={agentCreatorsSection} aria-labelledby={id}>
      <GroupLabel id={id} hint={copy.createHint}>
        {copy.createGroup}
      </GroupLabel>
      {!grants.overview && <ErrorMessage error={grants.error} />}
      {!grants.overview && !grants.error && (
        <ListCard labelledBy={id}>
          <ListRow label={copy.createGroup} value={unknownValue} />
        </ListCard>
      )}
      {grants.overview && draft && (
        <GrantPicker
          stacked
          entries={agents.map((agent) => ({ id: agent.id, name: agent.name }))}
          selected={creatorIds(draft, agents)}
          onChange={(ids) => onChange(withCreators(draft, ids))}
          typeLabel={copy.agentType}
          listLabel={copy.agentList}
          heading={copy.agentCount(creatorIds(draft, agents).length)}
          disabled={disabled}
          emptyText={copy.noAgents}
        />
      )}
      {grants.overview && agents.length > 0 && (
        <p className="field-description">{copy.createSub}</p>
      )}
    </section>
  );
}

/**
 * The Access block of one device: the agents that may use it, and per agent
 * "Reset and delete". The agent that created the device has it anyway; a phone is
 * for use only and has no such switch. Shown while there is an agent to choose.
 */
export function DeviceAgentAccess({ device, agents, draft, onChange, disabled }) {
  const { grants: copy } = devicesCopy;
  const id = useId();
  if (!agents.length || !draft) return null;
  const selected = deviceAgentIds(draft, agents, device.id);
  const entries = deviceAgentEntries(agents, device);
  const count = entries.filter(
    (entry) => entry.locked || selected.includes(entry.id),
  ).length;
  const rows = deviceManageRows(draft, agents, device);
  return (
    <div className="device-agent-access" role="group" aria-label={copy.access}>
      <GrantPicker
        stacked
        entries={entries}
        selected={selected}
        onChange={(ids) => onChange(withDeviceAgents(draft, device.id, ids))}
        typeLabel={copy.agentType}
        listLabel={copy.agentList}
        heading={copy.allowed(count)}
        disabled={disabled}
        emptyText={copy.noAgents}
      >
        {device.kind === "phone" && (
          <p className="field-description">{devicesCopy.list.phoneUseOnly}</p>
        )}
        {device.kind === "simulator" && device.owned !== true && (
          <p className="field-description">{devicesCopy.list.simulatorUseOnly}</p>
        )}
        {rows.length > 0 && (
          <div className="device-grant-permissions">
            <GroupLabel as="h3" id={`${id}-permissions`}>
              {devicesCopy.access.permissions}
            </GroupLabel>
            <ListCard labelledBy={`${id}-permissions`}>
              {rows.map((row) => (
                <ToggleRow
                  key={row.id}
                  label={copy.manage(row.name)}
                  checked={row.manage}
                  disabled={disabled}
                  onChange={(manage) =>
                    onChange(withDeviceManage(draft, device.id, row.id, manage))
                  }
                />
              ))}
            </ListCard>
          </div>
        )}
      </GrantPicker>
    </div>
  );
}
