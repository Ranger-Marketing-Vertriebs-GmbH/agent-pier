import React, { useState } from "react";
import ConfirmDialog from "../../components/ConfirmDialog.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow from "../../components/ListRow.jsx";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { devicesCopy as copy } from "../../lib/i18n/messages/devices.js";
import { locale } from "../../lib/i18n/index.js";
import RouteLink from "../assistants/RouteLink.jsx";
import { DeviceAgentAccess } from "./DeviceAgentGrants.jsx";
import { deviceRowView } from "./device-view.js";
import DeviceTakeoverRequests from "./view/DeviceTakeoverRequests.jsx";
import { deviceViewRoute } from "./routes.js";
import "./view/device-view.css";

// The moment a hold ends, as a time of day.
const clock = (at) =>
  new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });

export const devicesListSection = "devices-list";
// The question before a reset, a delete or a removal, in the words of the device's
// kind: a phone, an iPhone and a found simulator are removed (forgotten; an iPhone
// loses only AgentPier's UI driver), a simulator is reset and deleted on its Mac.
const dialogOf = ({ kind, device }) => {
  if (device.kind === "simulator") return `${kind}SimulatorDialog`;
  if (kind === "remove")
    return device.platform === "ios" ? "removeIphoneDialog" : "removePhoneDialog";
  return `${kind}Dialog`;
};
// Reset and delete lose data: the quieter destructive style beside the others.
const styles = { start: "secondary", stop: "secondary" };

// One device: name, state and details, what its image or failure means, who asks
// the owner to take it over, and its actions as buttons below (**Open** leads to its
// live view), which wrap on a phone and keep their 44px targets; below them its
// Access block (`access`: the agents and the page's draft of their grants).
function DeviceRow({
  device,
  view,
  status,
  devices,
  bytes,
  ask,
  navigate,
  access,
  bridges,
}) {
  const [error, setError] = useState("");
  const shown = deviceRowView(device, {
    availability: view.availability,
    installation: status,
    bytes,
    time: clock,
    bridges,
  });
  const open = (takeover = false) => (
    <RouteLink
      className={`button compact ${takeover ? "primary" : "secondary"}`}
      route={deviceViewRoute(device.id, { takeover })}
      navigate={navigate}
      aria-label={
        takeover
          ? copy.viewer.takeOverNamed(device.name)
          : copy.viewer.openNamed(device.name)
      }
    >
      {takeover ? copy.viewer.takeOver : copy.viewer.open}
    </RouteLink>
  );
  // Removing a phone is the device's delete on the server.
  const waiting = (kind) =>
    devices.pending.has(`${kind === "remove" ? "delete" : kind}:${device.id}`);
  // One request per device at a time: the server runs them one after another anyway.
  const busy = ["start", "stop", "reset", "delete"].some(waiting);
  const run = (kind) => {
    setError("");
    if (["reset", "delete", "remove"].includes(kind)) return ask({ kind, device });
    return void devices[kind](device.id).catch((failure) => setError(failure.message));
  };
  const hints = [...new Set(shown.actions.map((action) => action.hint).filter(Boolean))];
  return (
    <div className="device-row" role="group" aria-label={device.name}>
      <ListRow
        label={device.name}
        sub={shown.sub}
        status={{ tone: shown.tone, text: shown.stateText }}
      />
      {shown.note && (
        <div className="devices-note">
          <p>{shown.note}</p>
        </div>
      )}
      {shown.alert && (
        <p role="alert" className="devices-alert">
          {shown.alert}
        </p>
      )}
      <DeviceTakeoverRequests device={device} requests={device.takeoverRequests}>
        {open(true)}
      </DeviceTakeoverRequests>
      <div className="device-row-actions">
        {open()}
        {shown.actions.map((action) => (
          <button
            key={action.kind}
            type="button"
            className={`button compact ${styles[action.kind] ?? "destructive"}`}
            aria-label={action.name}
            disabled={action.disabled || busy}
            onClick={() => run(action.kind)}
          >
            {waiting(action.kind) ? commonCopy.pending : action.label}
          </button>
        ))}
        {/* Why a button is off, unless the note above already says it. */}
        {hints
          .filter((hint) => hint !== shown.note && hint !== shown.stateText)
          .map((hint) => (
            <p key={hint} className="device-row-hint">
              {hint}
            </p>
          ))}
      </div>
      <ErrorMessage error={error} />
      {access && (
        <DeviceAgentAccess
          device={device}
          agents={access.agents}
          draft={access.draft}
          onChange={access.onChange}
          disabled={access.disabled}
        />
      )}
    </div>
  );
}

/**
 * The devices group: one row per device and "New device". Reset and delete ask first;
 * their dialogs stay open with the busy state until the server is done (a running
 * device is stopped first, which can take half a minute). A phone of a paired
 * computer (`bridges`, to name it), and a simulator AgentPier found on a Mac, is
 * removed instead, behind its own question.
 */
export default function DeviceRows({
  view,
  status,
  devices,
  bytes,
  blocked,
  onCreate,
  navigate,
  access,
  bridges = [],
}) {
  const [asking, setAsking] = useState(null);
  const { list: text } = copy;
  const { settings, counts } = view;
  const empty = !view.availability.available
    ? view.availability.reason === "DEVICES_NOT_INSTALLED"
      ? text.emptyNotInstalled
      : text.emptyUnavailable
    : text.empty;
  const target = asking?.device;
  const dialog = asking && copy[dialogOf(asking)];
  return (
    <section id={devicesListSection} aria-labelledby="devices-list-label">
      <GroupLabel
        id="devices-list-label"
        action={{ label: text.add, onClick: onCreate, disabled: !!blocked }}
      >
        {text.group}
      </GroupLabel>
      {view.devices.length ? (
        <>
          <ListCard labelledBy="devices-list-label" className="devices-card">
            {view.devices.map((device) => (
              <DeviceRow
                key={device.id}
                device={device}
                view={view}
                status={status}
                devices={devices}
                bytes={bytes}
                ask={setAsking}
                navigate={navigate}
                access={access}
                bridges={bridges}
              />
            ))}
          </ListCard>
          {/* The limits count AgentPier's own emulators only. */}
          {view.availability.available && (
            <p className="field-description">
              {text.summary(
                counts.total,
                settings.maxDevices,
                counts.running,
                settings.maxRunning,
              )}
            </p>
          )}
        </>
      ) : (
        <p className="devices-empty">{empty}</p>
      )}
      {/* Why "New device" is off: the limit (the missing installation is said above). */}
      {blocked && view.availability.available && (
        <p className="field-description">{blocked}</p>
      )}
      {asking && (
        <ConfirmDialog
          title={dialog.title(target.name)}
          body={dialog.body}
          confirmLabel={dialog.confirm}
          destructive
          onCancel={() => setAsking(null)}
          onConfirm={async () => {
            await devices[asking.kind === "remove" ? "delete" : asking.kind](target.id);
            setAsking(null);
          }}
        />
      )}
    </section>
  );
}
