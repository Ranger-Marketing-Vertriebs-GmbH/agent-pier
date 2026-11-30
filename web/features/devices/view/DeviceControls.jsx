import React, { useState } from "react";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { typedText } from "./device-pointer.js";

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

/**
 * The device's keys as buttons, beside the picture while the owner controls it:
 * those of `keys` (the device's, from its stream), every one without it. On an iOS
 * Simulator (`simulator`) power locks it and is named so.
 */
export function DeviceKeys({ input, keys = null, simulator = false }) {
  const { viewer: text } = copy;
  const shown = keys ? deviceKeys.filter((key) => keys.includes(key)) : deviceKeys;
  return (
    <div className="device-view-keys" role="group" aria-label={text.keysLabel}>
      {shown.map((key) => (
        <button
          key={key}
          type="button"
          className="button secondary compact"
          onClick={() => input({ type: "key", key })}
        >
          {simulator && key === "power" ? text.simulator.lock : text.keys[key]}
        </button>
      ))}
    </div>
  );
}

/**
 * The field that types on the device: Enter (or Send) sends its text to the field
 * focused there and empties it. Any text is typed (AGENTPIER-510): plain ASCII as
 * keys, everything else through the device's clipboard; on an iOS Simulator or an
 * iPhone (`ios`: "simulator" or "iphone") as it is, by WebDriverAgent. What the
 * server refuses (a
 * control character, a missing component) shows beside the screen like every
 * refused input. The text is bounded here (`typedText`), not by the input's
 * `maxLength`, which would cut a pasted emoji in half.
 */
export function DeviceText({ input, ios = null }) {
  const { viewer: text } = copy;
  const [value, setValue] = useState("");
  const submit = (event) => {
    event.preventDefault();
    if (!value) return;
    if (input({ type: "text", text: value }) !== false) setValue("");
  };
  return (
    <form className="device-view-text" onSubmit={submit}>
      <div className="device-view-text-row">
        <input
          type="text"
          aria-label={text.textLabel}
          aria-describedby="device-view-text-hint"
          placeholder={text.textPlaceholder}
          value={value}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="send"
          onChange={(event) => setValue(typedText(event.target.value))}
        />
        <button type="submit" className="button secondary" disabled={!value}>
          {text.textSend}
        </button>
      </div>
      <p id="device-view-text-hint" className="field-description">
        {ios === "iphone"
          ? text.iphone.textHint
          : ios
            ? text.simulator.textHint
            : text.textHint}
      </p>
    </form>
  );
}
