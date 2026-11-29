import React, { useId } from "react";
import AsyncForm from "../../../components/AsyncForm.jsx";
import Modal from "../../../components/Modal.jsx";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { defaultPhoneName, foundPhoneView } from "./bridge-view.js";

/**
 * "Add phone": the phone a computer found (model, Android version, how it is
 * connected), what giving it to agents and sessions means, and its name (its model
 * by default). `add(name)` rejects with the refusal in words, shown in the form.
 * The phone is offered to nobody until the owner grants it.
 */
export default function AddPhoneDialog({ phone, add, close }) {
  const { addPhoneDialog: text } = copy;
  const hint = useId();
  const shown = foundPhoneView(phone);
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
            defaultValue={defaultPhoneName(phone)}
            autoComplete="off"
            aria-describedby={hint}
            data-autofocus
          />
        </label>
        <p id={hint} className="field-description">
          {text.hint}
        </p>
        <p className="field-description">{text.useOnly}</p>
      </AsyncForm>
    </Modal>
  );
}
