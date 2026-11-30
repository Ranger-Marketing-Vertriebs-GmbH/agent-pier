import React, { useId } from "react";
import ErrorMessage from "../../../components/ErrorMessage.jsx";
import ListRow from "../../../components/ListRow.jsx";
import { commonCopy } from "../../../lib/i18n/messages/common.js";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { locale } from "../../../lib/i18n/index.js";
import { bridgeRowView, foundPhoneView } from "./bridge-view.js";
import IphoneRows from "./IphoneRows.jsx";
import SimulatorRows from "./SimulatorRows.jsx";

// When a computer was last seen, as a date and time.
const moment = (at) =>
  new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
// Rename and unpair are quieter than the update.
const styles = { update: "primary", retry: "secondary", rename: "secondary" };

/**
 * The phones computer `bridge` found: each with its model, Android version and how
 * it is connected; one that answers and is not added yet has **Add phone …**
 * (`onAdd(phone)`), an unauthorized, offline or ambiguous one says why it cannot be
 * added, and an added one names its device.
 */
function FoundPhones({ bridge, devices, onAdd, pending }) {
  const { found: text } = copy.bridges;
  const id = useId();
  const phones = Array.isArray(bridge.found) ? bridge.found : [];
  if (!phones.length)
    return (
      <p className="device-row-hint bridge-found-empty">
        {bridge.online ? text.empty : text.offlineEmpty}
      </p>
    );
  return (
    <div className="bridge-found" role="group" aria-labelledby={id}>
      <h3 id={id} className="bridge-found-label">
        {text.label(bridge.name)}
      </h3>
      {phones.map((phone) => {
        const shown = foundPhoneView(phone, devices);
        const busy = pending.has(`add:${bridge.id}:${phone.identity}`);
        return (
          <div
            key={phone.identity}
            className="bridge-phone"
            role="group"
            aria-label={shown.label}
          >
            <ListRow label={shown.label} sub={shown.sub} value={shown.added} />
            {shown.reason && (
              <p className="devices-note bridge-phone-reason">{shown.reason}</p>
            )}
            {shown.addable && (
              <div className="device-row-actions">
                <button
                  type="button"
                  className="button compact primary"
                  aria-label={text.addNamed(shown.label)}
                  disabled={busy}
                  onClick={() => onAdd(phone)}
                >
                  {busy ? commonCopy.pending : text.add}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * One paired computer: its name and connection, system, when it was last seen, why
 * adb cannot run there, its update state, and its actions (**Update now**, **Try
 * again …** for a version that failed, **Rename …**, **Unpair …**); below them the
 * phones it found, and on a Mac with Xcode its iOS Simulators (SimulatorRows.jsx)
 * and its iPhones (IphoneRows.jsx). `act(kind, bridge)` runs or asks for an
 * action; `onAdd(phone)`, `onAddSimulator(simulator)` and `onAddIphone(iphone)` ask
 * to add what it found, `onCreate()` for a new simulator there, `onRetry()` fetches
 * WebDriverAgent again and `onApps(allowed)` turns simulator apps on or off on that
 * Mac; `onTeam(id | null)` chooses its Apple team and `onRetryIphone()` builds the
 * iPhones' UI driver again.
 */
export function BridgeRow({
  bridge,
  devices,
  pending,
  act,
  onAdd,
  onAddSimulator,
  onCreate,
  onRetry,
  onApps,
  onAddIphone,
  onTeam,
  onRetryIphone,
  error = "",
}) {
  const shown = bridgeRowView(bridge, { time: moment });
  const busy = (kind) =>
    pending.has(`${kind === "retry" ? "update" : kind}:${bridge.id}`);
  return (
    <div className="device-row" role="group" aria-label={bridge.name}>
      <ListRow
        label={bridge.name}
        sub={shown.sub}
        status={{ tone: shown.tone, text: shown.stateText }}
      />
      {shown.note && (
        <div className="devices-note" role="status">
          <p>{shown.note}</p>
        </div>
      )}
      {(shown.outdated || shown.problem) && (
        <p role="alert" className="devices-alert">
          {shown.outdated || shown.problem}
        </p>
      )}
      {shown.update && (
        <p className={shown.updateTone ? "devices-alert" : "devices-note"}>
          {shown.update}
        </p>
      )}
      <div className="device-row-actions">
        {shown.actions.map((action) => (
          <button
            key={action.kind}
            type="button"
            className={`button compact ${styles[action.kind] ?? "destructive"}`}
            aria-label={action.name}
            disabled={busy(action.kind)}
            onClick={() => act(action.kind, bridge)}
          >
            {busy(action.kind) ? commonCopy.pending : action.label}
          </button>
        ))}
      </div>
      <ErrorMessage error={error} />
      <FoundPhones bridge={bridge} devices={devices} onAdd={onAdd} pending={pending} />
      <SimulatorRows
        bridge={bridge}
        devices={devices}
        pending={pending}
        onRetry={onRetry}
        onCreate={onCreate}
        onAdd={onAddSimulator}
        onApps={onApps}
      />
      <IphoneRows
        bridge={bridge}
        devices={devices}
        pending={pending}
        onTeam={onTeam}
        onRetry={onRetryIphone}
        onAdd={onAddIphone}
      />
    </div>
  );
}
