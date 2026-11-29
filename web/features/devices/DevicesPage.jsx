import React, { useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import { NumberRow } from "../../components/ListRow.jsx";
import SaveBar from "../../components/SaveBar.jsx";
import UnsavedChangesSheet from "../../components/UnsavedChangesSheet.jsx";
import { usePageAction } from "../../app/page-action.js";
import { formatBytes } from "../../lib/format-bytes.js";
import { locale } from "../../lib/i18n/index.js";
import { devicesCopy as copy } from "../../lib/i18n/messages/devices.js";
import useTabDraft from "../../lib/settings/useTabDraft.js";
import useUnsavedChangesGuard from "../../lib/settings/useUnsavedChangesGuard.js";
import { screenOf } from "../../app/route-screens.js";
import DevicesFrame from "./DevicesFrame.jsx";
import { AgentCreators } from "./DeviceAgentGrants.jsx";
import DeviceCreateDialog from "./DeviceCreateDialog.jsx";
import DeviceInstallCard from "./DeviceInstallCard.jsx";
import DeviceRows from "./DeviceRows.jsx";
import { deviceCreateAction } from "./device-actions.js";
import { grantsDraft, grantsStep } from "./agent-grants.js";
import { createBlocked, readLimits } from "./device-view.js";
import useAgentGrants from "./useAgentGrants.js";
import useDevices from "./useDevices.js";
import "./devices.css";

// For useUnsavedChangesGuard: navigations that keep the limits' draft on screen.
const stays = (request) => {
  const next = screenOf(request?.next);
  return next?.view === "devices" && !next.deviceId;
};
const limitKeys = ["maxDevices", "maxRunning"];
// The bar names what it saves: the limits, the agents' access, or both.
const saveLabel = (changed) =>
  changed.every((key) => limitKeys.includes(key))
    ? copy.limits.save
    : changed.every((key) => key === "agentGrants")
      ? copy.grants.save
      : undefined;

/**
 * Devices (menu › Devices, /devices), owner only: everything about Android devices.
 * Without the emulator components it shows their installation; with them the devices
 * with their lifecycle and each one's Access block, "Agents may create devices", the
 * two limits, and the components' state with their update and removal. State follows
 * the live topics (useDevices.js, useAgentGrants.js); the limits and the agents'
 * access are a draft with a save bar, everything else acts at once behind its
 * confirmation.
 */
export default function DevicesPage({ frame }) {
  const devices = useDevices();
  const { view, status } = devices;
  const [creating, setCreating] = useState(false);
  // Components are there (also outdated ones, or while they are removed).
  const installed = !!status?.installed;
  const listed = !!view && (installed || !status);
  const grants = useAgentGrants(listed && view.availability.available);
  const { overview } = grants;
  const draft = useTabDraft({
    server: view
      ? {
          maxDevices: view.settings.maxDevices,
          maxRunning: view.settings.maxRunning,
          ...(overview && { agentGrants: grantsDraft(overview) }),
        }
      : undefined,
  });
  const steps = [
    {
      id: "limits",
      keys: limitKeys,
      get label() {
        return copy.limits.group;
      },
      run: async ({ values }) => {
        const limits = readLimits(values);
        if (!limits) throw new Error(copy.limits.invalid);
        return devices.saveLimits(limits);
      },
    },
    grantsStep({ save: grants.save, devices: () => view?.devices ?? [] }),
  ];
  const save = () => draft.save(steps);
  const sheet = useUnsavedChangesGuard({ draft, tab: copy.area, save, stays });
  const blocked = view ? createBlocked(view) : "";
  // ⌘K "New device" opens the dialog once the page knows that a device can be made.
  usePageAction(deviceCreateAction, () => setCreating(true), !!view && !blocked);
  const bytes = (value) => formatBytes(value, locale);
  const access = {
    agents: overview?.agents ?? [],
    draft: overview ? draft.values.agentGrants : null,
    onChange: (next) => draft.set("agentGrants", next),
    disabled: draft.saving,
  };
  const installation = status && (
    <DeviceInstallCard status={status} view={view} devices={devices} bytes={bytes} />
  );
  return (
    <DevicesFrame
      frame={frame}
      bar={
        <SaveBar
          draft={draft}
          onSave={save}
          onOverwrite={() => draft.overwrite(steps)}
          saveLabel={saveLabel(draft.changedKeys)}
        />
      }
    >
      <div className="devices-page">
        <p className="devices-intro">{copy.intro}</p>
        {devices.loading && !status && !view && <p role="status">{copy.loading}</p>}
        <ErrorMessage error={!status || !view ? devices.error : ""} />
        {!installed && installation}
        {listed && view.availability.available && (
          <AgentCreators
            grants={grants}
            draft={access.draft}
            onChange={access.onChange}
            disabled={access.disabled}
          />
        )}
        {listed && (
          <DeviceRows
            view={view}
            status={status}
            devices={devices}
            bytes={bytes}
            blocked={blocked}
            onCreate={() => setCreating(true)}
            navigate={frame.go}
            access={access}
          />
        )}
        {listed && (
          <section aria-labelledby="devices-limits">
            <GroupLabel id="devices-limits">{copy.limits.group}</GroupLabel>
            <ListCard labelledBy="devices-limits">
              <NumberRow
                label={copy.limits.maxDevices}
                sub={copy.limits.maxDevicesSub}
                value={draft.values.maxDevices ?? ""}
                min={1}
                max={20}
                step={1}
                disabled={draft.saving}
                onChange={(value) => draft.set("maxDevices", value)}
              />
              <NumberRow
                label={copy.limits.maxRunning}
                sub={copy.limits.maxRunningSub}
                value={draft.values.maxRunning ?? ""}
                min={1}
                max={5}
                step={1}
                disabled={draft.saving}
                onChange={(value) => draft.set("maxRunning", value)}
              />
            </ListCard>
            <p className="field-description">{copy.limits.idle}</p>
          </section>
        )}
        {installed && installation}
      </div>
      {creating && (
        <DeviceCreateDialog create={devices.create} close={() => setCreating(false)} />
      )}
      <UnsavedChangesSheet {...sheet} />
    </DevicesFrame>
  );
}
