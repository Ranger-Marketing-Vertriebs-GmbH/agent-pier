import React, { useId } from "react";
import AsyncForm from "../../../components/AsyncForm.jsx";
import Modal from "../../../components/Modal.jsx";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { defaultIphoneName, foundIphoneView } from "./iphone-view.js";

/**
 * "Add iPhone": an iPhone a Mac found (model, iOS version, connection), what giving
 * it to agents and sessions means (every app on it, the files of development apps,
 * installs signed for it; never an erase; keep it unlocked), and its name (its
 * name on the Mac by default). `add(name)` rejects with the refusal in words, shown
 * in the form. The iPhone is offered to nobody until the owner grants it.
 */
export default function AddIphoneDialog({ iphone, add, close }) {
  const { addIphoneDialog: text } = copy;
  const hint = useId();
  const shown = foundIphoneView(iphone);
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
            defaultValue={defaultIphoneName(iphone)}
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
