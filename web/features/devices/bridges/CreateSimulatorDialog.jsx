import React, { useId, useState } from "react";
import AsyncForm from "../../../components/AsyncForm.jsx";
import Modal from "../../../components/Modal.jsx";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { iosRowView, simulatorChoices } from "./simulator-view.js";

/**
 * "New simulator": the Mac it is created on (`macs`, the paired Macs that can make
 * one now; `bridge` first), its name, and a device type and an iOS version of those
 * that Mac reports (the first iPhone and the newest version by default, as the
 * server picks them), with that Mac's limits. `create({ name, bridgeId,
 * deviceType, runtime })` rejects with the refusal in words, shown in the form.
 */
export default function CreateSimulatorDialog({ macs, bridge, devices, create, close }) {
  const { createSimulatorDialog: text } = copy;
  const hint = useId();
  const limits = useId();
  const [macId, setMacId] = useState(bridge?.id ?? macs[0]?.id ?? "");
  const mac = macs.find((entry) => entry.id === macId) ?? macs[0];
  const choices = simulatorChoices(mac);
  const [picked, setPicked] = useState({});
  const ofMac = picked[mac?.id] ?? {};
  const deviceType = ofMac.deviceType ?? choices.deviceType ?? "";
  const runtime = ofMac.runtime ?? choices.runtime ?? "";
  const pick = (key, value) =>
    setPicked((before) => ({ ...before, [mac.id]: { ...ofMac, [key]: value } }));
  const row = mac ? iosRowView(mac, devices) : null;
  return (
    <Modal title={text.title} close={close}>
      <AsyncForm
        button={text.submit}
        close={close}
        disabled={!mac || !deviceType || !runtime}
        submit={async (data) => {
          await create({
            name: String(data.get("name") || "").trim(),
            bridgeId: mac.id,
            deviceType,
            runtime,
          });
          close();
        }}
      >
        {macs.length > 1 && (
          <label>
            {text.computer}
            <select value={mac?.id ?? ""} onChange={(e) => setMacId(e.target.value)}>
              {macs.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {text.name}
          <input
            name="name"
            required
            maxLength={40}
            placeholder={text.placeholder}
            autoComplete="off"
            aria-describedby={hint}
            data-autofocus
          />
        </label>
        <p id={hint} className="field-description">
          {text.nameHint}
        </p>
        <label>
          {text.deviceType}
          <select value={deviceType} onChange={(e) => pick("deviceType", e.target.value)}>
            {choices.deviceTypes.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {text.runtime}
          <select
            value={runtime}
            aria-describedby={limits}
            onChange={(e) => pick("runtime", e.target.value)}
          >
            {choices.runtimes.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name || entry.version}
              </option>
            ))}
          </select>
        </label>
        {row && (
          <p id={limits} className="field-description">
            {row.limits}
          </p>
        )}
      </AsyncForm>
    </Modal>
  );
}
