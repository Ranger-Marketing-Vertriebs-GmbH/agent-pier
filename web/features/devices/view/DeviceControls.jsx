import React, { useState } from "react";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { typeable } from "./device-pointer.js";

/** The device keys the view offers as buttons, in the tools' names for them. */
export const deviceKeys = [
  "back",
  "home",
  "app_switch",
  "enter",
  "delete",
  "power",
  "volume_up",
  "volume_down",
];

/** The device's keys as buttons, beside the picture while the owner controls it. */
export function DeviceKeys({ input }) {
  const { viewer: text } = copy;
  return (
    <div className="device-view-keys" role="group" aria-label={text.keysLabel}>
      {deviceKeys.map((key) => (
        <button
          key={key}
          type="button"
          className="button secondary compact"
          onClick={() => input({ type: "key", key })}
        >
          {text.keys[key]}
        </button>
      ))}
    </div>
  );
}

/**
 * The field that types on the device: Enter (or Send) sends its text to the field
 * focused there and empties it. A device types printable ASCII only in this version
 * (AGENTPIER-510), so other characters are refused here in words and nothing is sent.
 */
export function DeviceText({ input }) {
  const { viewer: text } = copy;
  const [value, setValue] = useState("");
  const [refused, setRefused] = useState(false);
  const submit = (event) => {
    event.preventDefault();
    if (!value) return;
    if (!typeable(value)) return setRefused(true);
    if (input({ type: "text", text: value }) !== false) setValue("");
  };
  return (
    <form className="device-view-text" onSubmit={submit}>
      <div className="device-view-text-row">
        <input
          type="text"
          aria-label={text.textLabel}
          aria-describedby="device-view-text-hint"
          aria-invalid={refused || undefined}
          placeholder={text.textPlaceholder}
          value={value}
          maxLength={1000}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="send"
          onChange={(event) => {
            setValue(event.target.value);
            setRefused(false);
          }}
        />
        <button type="submit" className="button secondary" disabled={!value}>
          {text.textSend}
        </button>
      </div>
      {refused ? (
        <p id="device-view-text-hint" role="alert" className="device-view-refusal">
          {copy.codes.DEVICE_TEXT_UNSUPPORTED}
        </p>
      ) : (
        <p id="device-view-text-hint" className="field-description">
          {text.textHint}
        </p>
      )}
    </form>
  );
}
