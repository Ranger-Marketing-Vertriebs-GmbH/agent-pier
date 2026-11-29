import React, { useRef, useState } from "react";
import ConfirmDialog from "../../../components/ConfirmDialog.jsx";
import AsyncForm from "../../../components/AsyncForm.jsx";
import ErrorMessage from "../../../components/ErrorMessage.jsx";
import GroupLabel from "../../../components/GroupLabel.jsx";
import ListCard from "../../../components/ListCard.jsx";
import ListRow, { unknownValue } from "../../../components/ListRow.jsx";
import Modal from "../../../components/Modal.jsx";
import { usePageAction } from "../../../app/page-action.js";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { bridgePairAction, phoneAddAction } from "../device-actions.js";
import { codeText } from "../device-view.js";
import AddPhoneDialog from "./AddPhoneDialog.jsx";
import { BridgeRow } from "./BridgeRows.jsx";
import PairBridgeDialog from "./PairBridgeDialog.jsx";
import { foundPhoneView } from "./bridge-view.js";
import "./bridges.css";

export const bridgesSection = "devices-bridges";

// "Rename computer": one name.
function RenameDialog({ bridge, rename, close }) {
  const { renameDialog: text } = copy.bridges;
  return (
    <Modal title={text.title} close={close}>
      <AsyncForm
        button={text.submit}
        close={close}
        submit={async (data) => {
          await rename(String(data.get("name") || "").trim());
          close();
        }}
      >
        <label>
          {text.name}
          <input
            name="name"
            required
            maxLength={64}
            defaultValue={bridge.name}
            autoComplete="off"
            data-autofocus
          />
        </label>
        <p className="field-description">{text.hint}</p>
      </AsyncForm>
    </Modal>
  );
}

/**
 * The Computers group of the Devices page: every paired computer (device bridge)
 * with its connection, adb, update state and actions, and the phones it found with
 * **Add phone …**; **Pair a computer** opens the pairing dialog. ⌘K "Pair a
 * computer" and "Add phone" open their dialogs here (usePageAction). `bridges` is
 * useBridges, `devices` the device list (to name a found phone's device).
 */
export default function BridgesSection({ bridges, devices }) {
  const { bridges: text } = copy;
  const [pairing, setPairing] = useState(false);
  // { kind: "rename" | "unpair" | "retry" | "add", bridge, phone? }
  const [asking, setAsking] = useState(null);
  // A refused action of a row, said in that row: `{ id, message }`.
  const [error, setError] = useState(null);
  // ⌘K "Add phone" found nothing to add: said here, with the group in view.
  const [nothing, setNothing] = useState(false);
  const section = useRef(null);
  const list = bridges.bridges;
  const ready = !!bridges.view;
  usePageAction(bridgePairAction, () => setPairing(true), ready);
  // The first phone a computer found that can be added.
  const addable = list
    .flatMap((bridge) => (bridge.found ?? []).map((phone) => ({ bridge, phone })))
    .find(({ phone }) => foundPhoneView(phone, devices).addable);
  usePageAction(
    phoneAddAction,
    () => {
      if (addable) return setAsking({ kind: "add", ...addable });
      setNothing(true);
      section.current?.scrollIntoView({ block: "start" });
      section.current?.focus({ preventScroll: true });
    },
    ready,
  );
  const act = (kind, bridge) => {
    setError(null);
    if (kind === "update")
      return void bridges
        .update(bridge.id)
        .catch((failure) => setError({ id: bridge.id, message: failure.message }));
    setAsking({ kind, bridge });
  };
  const close = () => setAsking(null);
  const target = asking?.bridge;
  const phones = target
    ? devices.filter(
        (device) => device.place?.kind === "bridge" && device.place.id === target.id,
      )
    : [];
  const kit = bridges.kit;
  return (
    <section
      id={bridgesSection}
      aria-labelledby="devices-bridges-label"
      ref={section}
      tabIndex={-1}
    >
      <GroupLabel
        id="devices-bridges-label"
        hint={text.hint}
        action={{ label: text.pair, onClick: () => setPairing(true), disabled: !ready }}
      >
        {text.group}
      </GroupLabel>
      {nothing && !addable && (
        <p className="field-description" role="status">
          {text.nothingToAdd}
        </p>
      )}
      {!ready && <ErrorMessage error={bridges.error} />}
      {!ready && !bridges.error && (
        <ListCard labelledBy="devices-bridges-label">
          <ListRow label={text.group} value={unknownValue} />
        </ListCard>
      )}
      {ready && list.length === 0 && <p className="devices-empty">{text.empty}</p>}
      {ready && list.length > 0 && (
        <ListCard labelledBy="devices-bridges-label" className="devices-card">
          {list.map((bridge) => (
            <BridgeRow
              key={bridge.id}
              bridge={bridge}
              devices={devices}
              pending={bridges.pending}
              act={act}
              error={error?.id === bridge.id ? error.message : ""}
              onAdd={(phone) => setAsking({ kind: "add", bridge, phone })}
            />
          ))}
        </ListCard>
      )}
      {ready && list.length > 0 && kit?.state === "downloading" && (
        <p className="field-description" role="status">
          {text.kit.downloading}
        </p>
      )}
      {ready && list.length > 0 && kit?.state === "failed" && (
        <p className="devices-alert bridge-kit" role="alert">
          {codeText(kit.failure?.code ?? "DEVICE_BRIDGE_KIT_FAILED")}
        </p>
      )}
      {pairing && <PairBridgeDialog bridges={bridges} close={() => setPairing(false)} />}
      {asking?.kind === "add" && (
        <AddPhoneDialog
          phone={asking.phone}
          add={(name) => bridges.addPhone(target.id, asking.phone.identity, name)}
          close={close}
        />
      )}
      {asking?.kind === "rename" && (
        <RenameDialog
          bridge={target}
          rename={(name) => bridges.rename(target.id, name)}
          close={close}
        />
      )}
      {asking?.kind === "unpair" && (
        <ConfirmDialog
          title={text.unpairDialog.title(target.name)}
          body={[
            text.unpairDialog.body,
            phones.length
              ? text.unpairDialog.phones(phones.map((device) => device.name).join(", "))
              : "",
          ]}
          confirmLabel={text.unpairDialog.confirm}
          destructive
          onCancel={close}
          onConfirm={async () => {
            await bridges.unpair(target.id);
            close();
          }}
        />
      )}
      {asking?.kind === "retry" && (
        <ConfirmDialog
          title={text.retryDialog.title(target.name)}
          body={text.retryDialog.body}
          confirmLabel={text.retryDialog.confirm}
          focusCancel
          onCancel={close}
          onConfirm={async () => {
            await bridges.update(target.id, { force: true });
            close();
          }}
        />
      )}
    </section>
  );
}
