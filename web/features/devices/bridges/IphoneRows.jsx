import React, { useId } from "react";
import CodeBlock from "../../../components/CodeBlock.jsx";
import ListRow, { SelectRow } from "../../../components/ListRow.jsx";
import { commonCopy } from "../../../lib/i18n/messages/common.js";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import {
  KEYCHAIN_COMMAND,
  canSign,
  foundIphoneView,
  iphoneRowView,
} from "./iphone-view.js";

/**
 * The iPhones a Mac found: each with its model, iOS version, connection and state;
 * a ready one that is not added yet, on a Mac that can sign, has **Add iPhone …**
 * (`onAdd(iphone)`), any other says the step to take on the phone, and an added one
 * names its device.
 */
function FoundIphones({ bridge, devices, onAdd, pending }) {
  const { iphones: text } = copy.bridges;
  const id = useId();
  const iphones = Array.isArray(bridge.iphones) ? bridge.iphones : [];
  if (!iphones.length)
    return (
      <p
        className="device-row-hint bridge-found-empty bridge-iphones-found"
        tabIndex={-1}
      >
        {text.empty}
      </p>
    );
  const signing = canSign(bridge);
  return (
    <div
      className="bridge-found bridge-iphones-found"
      role="group"
      aria-labelledby={id}
      tabIndex={-1}
    >
      <h3 id={id} className="bridge-found-label">
        {text.label(bridge.name)}
      </h3>
      {iphones.map((iphone) => {
        const shown = foundIphoneView(iphone, devices, { signing });
        const busy = pending.has(`add:${bridge.id}:${iphone.udid}`);
        return (
          <div
            key={iphone.udid}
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
                  onClick={() => onAdd(iphone)}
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
 * The iPhone part of a Mac's row (iphone-view.js iphoneRowView), or nothing for a
 * computer that does not serve iPhones: whether they can be used and with which
 * Apple team, the problem in words (with the one-time keychain command when
 * signing cannot reach the key), the **Apple team** select of the paid teams Xcode
 * lists there (`onTeam(id | null)`, disabled while the Mac is offline or the change
 * runs), the UI driver's state with **Try again** after a failed build
 * (`onRetry()`), and the iPhones it found with **Add iPhone …** (`onAdd(iphone)`).
 */
export default function IphoneRows({ bridge, devices, pending, onTeam, onRetry, onAdd }) {
  const { iphoneWda: wdaText } = copy.bridges;
  const shown = iphoneRowView(bridge);
  if (!shown) return null;
  const retrying = pending.has(`prepare-iphone:${bridge.id}`);
  return (
    <>
      <div className="bridge-ios bridge-iphones" role="group" aria-label={shown.line}>
        <p className="bridge-ios-line">{shown.line}</p>
        {shown.problem && (
          <p role="alert" className="devices-alert">
            {shown.problem}
          </p>
        )}
        {shown.team && (
          <div className="bridge-iphone-team">
            <SelectRow
              label={shown.team.label}
              sub={shown.team.hint}
              value={shown.team.value}
              options={shown.team.options}
              disabled={shown.team.disabled || pending.has(`team:${bridge.id}`)}
              onChange={(value) => onTeam(value || null)}
            />
          </div>
        )}
        {shown.wda && (
          <p className={shown.wda.alert ? "devices-alert" : "devices-note"}>
            {shown.wda.text}
          </p>
        )}
        {shown.keychain && (
          <div
            className="bridge-iphone-command"
            role="region"
            aria-label={wdaText.keychainCommand}
          >
            <CodeBlock copyText={KEYCHAIN_COMMAND}>{KEYCHAIN_COMMAND}</CodeBlock>
          </div>
        )}
        {shown.wda?.retry && (
          <div className="device-row-actions">
            <button
              type="button"
              className="button compact secondary"
              aria-label={wdaText.retryNamed(bridge.name)}
              disabled={retrying}
              onClick={onRetry}
            >
              {retrying ? commonCopy.pending : wdaText.retry}
            </button>
          </div>
        )}
      </div>
      {shown.found && (
        <FoundIphones bridge={bridge} devices={devices} onAdd={onAdd} pending={pending} />
      )}
    </>
  );
}
