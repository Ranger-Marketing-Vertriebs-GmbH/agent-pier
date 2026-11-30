import React, { useId } from "react";
import ListRow from "../../../components/ListRow.jsx";
import Switch from "../../../components/Switch.jsx";
import { commonCopy } from "../../../lib/i18n/messages/common.js";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { foundSimulatorView, iosRowView } from "./simulator-view.js";

/**
 * The iOS part of a Mac's row (`ios`, simulator-view.js iosRowView): whether its
 * simulators can run, with Xcode's and iOS's versions or the problem in words;
 * WebDriverAgent's state, with **Try again** after a failed download
 * (`onRetry()`); the **Simulator apps** switch (`onApps(allowed)`, disabled while
 * the Mac is offline or the change runs), with what it means; the Mac's limits and
 * **New simulator …** (`onCreate()`).
 */
export function IosLines({ bridge, ios, pending, onRetry, onCreate, onApps }) {
  const { ios: text } = copy.bridges;
  const retrying = pending.has(`prepare:${bridge.id}`);
  const hintId = useId();
  return (
    <div className="bridge-ios" role="group" aria-label={ios.line}>
      <p className="bridge-ios-line">{ios.line}</p>
      {ios.problem && (
        <p role="alert" className="devices-alert">
          {ios.problem}
        </p>
      )}
      {ios.wda && (
        <p className={ios.wda.alert ? "devices-alert" : "devices-note"}>{ios.wda.text}</p>
      )}
      {ios.apps && (
        <div className="bridge-ios-apps">
          <Switch
            label={ios.apps.label}
            aria-label={ios.apps.name}
            aria-describedby={hintId}
            checked={ios.apps.allowed}
            disabled={ios.apps.disabled || pending.has(`apps:${bridge.id}`)}
            onChange={onApps}
          />
          <p id={hintId} className="device-row-hint">
            {ios.apps.hint}
          </p>
        </div>
      )}
      {!ios.problem && <p className="device-row-hint">{ios.limits}</p>}
      {(ios.wda?.retry || ios.create) && (
        <div className="device-row-actions">
          {ios.wda?.retry && (
            <button
              type="button"
              className="button compact secondary"
              aria-label={text.wda.retryNamed(bridge.name)}
              disabled={retrying}
              onClick={onRetry}
            >
              {retrying ? commonCopy.pending : text.wda.retry}
            </button>
          )}
          {ios.create && (
            <button
              type="button"
              className="button compact primary"
              aria-label={text.createNamed(bridge.name)}
              onClick={onCreate}
            >
              {text.create}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The simulators a Mac found: each with its device type, iOS version, state and
 * whether AgentPier created it; one that is not added yet has **Add simulator …**
 * (`onAdd(simulator)`), an added one names its device; `empty` is what an empty
 * list says.
 */
export function FoundSimulators({ bridge, devices, empty, onAdd, pending }) {
  const { simulators: text } = copy.bridges;
  const id = useId();
  const simulators = Array.isArray(bridge.simulators) ? bridge.simulators : [];
  if (!simulators.length)
    return <p className="device-row-hint bridge-found-empty">{empty}</p>;
  return (
    <div className="bridge-found" role="group" aria-labelledby={id}>
      <h3 id={id} className="bridge-found-label">
        {text.label(bridge.name)}
      </h3>
      {simulators.map((simulator) => {
        const shown = foundSimulatorView(simulator, devices);
        const busy = pending.has(`add:${bridge.id}:${simulator.udid}`);
        return (
          <div
            key={simulator.udid}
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
                  onClick={() => onAdd(simulator)}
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

/** A Mac's iOS lines and its simulators, or nothing for a computer without them. */
export default function SimulatorRows({
  bridge,
  devices,
  pending,
  onRetry,
  onCreate,
  onAdd,
  onApps,
}) {
  const ios = iosRowView(bridge, devices);
  if (!ios) return null;
  return (
    <>
      <IosLines
        bridge={bridge}
        ios={ios}
        pending={pending}
        onRetry={onRetry}
        onCreate={onCreate}
        onApps={onApps}
      />
      {!ios.problem && bridge.online && (
        <FoundSimulators
          bridge={bridge}
          devices={devices}
          empty={ios.empty}
          onAdd={onAdd}
          pending={pending}
        />
      )}
    </>
  );
}
