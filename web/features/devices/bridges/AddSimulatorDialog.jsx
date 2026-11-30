import React, { useId } from "react";
import AsyncForm from "../../../components/AsyncForm.jsx";
import Modal from "../../../components/Modal.jsx";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { defaultSimulatorName, foundSimulatorView } from "./simulator-view.js";

/**
 * "Add simulator": a simulator a Mac found (device type, iOS version, state), what
 * giving it to agents and sessions means, and its name (its name on the Mac by
 * default). `add(name)` rejects with the refusal in words, shown in the form. The
 * simulator is offered to nobody until the owner grants it. One AgentPier created
 * there earlier is AgentPier's again, and the dialog says so.
 */
export default function AddSimulatorDialog({ simulator, add, close }) {
  const { addSimulatorDialog: text } = copy;
  const hint = useId();
  const shown = foundSimulatorView(simulator);
  return (
    <Modal title={text.title(shown.label)} close={close}>
      <AsyncForm
        button={text.submit}
        close={close}
        submit={async (data) => {
          await add(String(data.get("name") || "").trim());
          close();
        }}
      >
        {shown.sub && <p className="field-description">{shown.sub}</p>}
        <p className="devices-alert bridge-warning">{text.warning}</p>
        <label>
          {text.name}
          <input
            name="name"
            required
            maxLength={40}
            defaultValue={defaultSimulatorName(simulator)}
            autoComplete="off"
            aria-describedby={hint}
            data-autofocus
          />
        </label>
        <p id={hint} className="field-description">
          {text.hint}
        </p>
        {shown.created && <p className="field-description">{text.created}</p>}
      </AsyncForm>
    </Modal>
  );
}
