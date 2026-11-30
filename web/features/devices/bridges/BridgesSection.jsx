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
import {
  appleTeamAction,
  bridgePairAction,
  foundIphonesAction,
  iphoneAddAction,
  phoneAddAction,
  simulatorAddAction,
  simulatorAppsAction,
  simulatorCreateAction,
} from "../device-actions.js";
import { codeText } from "../device-view.js";
import AddIphoneDialog from "./AddIphoneDialog.jsx";
import AddPhoneDialog from "./AddPhoneDialog.jsx";
import AddSimulatorDialog from "./AddSimulatorDialog.jsx";
import { BridgeRow } from "./BridgeRows.jsx";
import CreateSimulatorDialog from "./CreateSimulatorDialog.jsx";
import PairBridgeDialog from "./PairBridgeDialog.jsx";
import { foundPhoneView } from "./bridge-view.js";
import { firstAddableIphone, isIphone } from "./iphone-view.js";
import {
  creatableMacs,
  firstAddableSimulator,
  unpairSimulators,
} from "./simulator-view.js";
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
 * **Add phone …**; a Mac with Xcode also its iOS Simulators with **Add simulator …**
 * and **New simulator …**, and its iPhones with the **Apple team** select and **Add
 * iPhone …**. **Pair a computer** opens the pairing dialog. ⌘K "Pair a computer",
 * "Add phone", "Add simulator", "New simulator" and "Add iPhone" open their dialogs
 * here (usePageAction), "Simulator apps" and "Apple team" bring the first Mac's
 * switch or select into view. `bridges`
 * is useBridges, `devices` the device list (to name a found phone's device, and to
 * count a Mac's simulators), `createSimulator` useDevices' create of a simulator.
 */
export default function BridgesSection({ bridges, devices, createSimulator }) {
  const { bridges: text } = copy;
  const [pairing, setPairing] = useState(false);
  // { kind: "rename" | "unpair" | "retry" | "add" | "add-simulator" | "add-iphone" |
  //   "create", bridge, phone?, simulator?, iphone? }
  const [asking, setAsking] = useState(null);
  // A refused action of a row, said in that row: `{ id, message }`.
  const [error, setError] = useState(null);
  // ⌘K found nothing to add or no Mac to create on: said here, with the group in
  // view (`phone`, `simulator`, `iphone`, `create`), or "" for nothing to say.
  const [nothing, setNothing] = useState("");
  const section = useRef(null);
  const list = bridges.bridges;
  const ready = !!bridges.view;
  usePageAction(bridgePairAction, () => setPairing(true), ready);
  // The first phone a computer found that can be added.
  const addable = list
    .flatMap((bridge) => (bridge.found ?? []).map((phone) => ({ bridge, phone })))
    .find(({ phone }) => foundPhoneView(phone, devices).addable);
  const show = (what) => {
    setNothing(what);
    section.current?.scrollIntoView({ block: "start" });
    section.current?.focus({ preventScroll: true });
  };
  usePageAction(
    phoneAddAction,
    () => (addable ? setAsking({ kind: "add", ...addable }) : show("phone")),
    ready,
  );
  const addableSimulator = firstAddableSimulator(list, devices);
  usePageAction(
    simulatorAddAction,
    () =>
      addableSimulator
        ? setAsking({ kind: "add-simulator", ...addableSimulator })
        : show("simulator"),
    ready,
  );
  const macs = creatableMacs(list, devices);
  usePageAction(
    simulatorCreateAction,
    () => (macs.length ? setAsking({ kind: "create", bridge: null }) : show("create")),
    ready,
  );
  // ⌘K Simulator apps, Apple team and Found iPhones: the first Mac's switch,
  // select or found iPhones, in view and focused; without one the group comes into
  // view with what `missing` says (or nothing).
  const reveal = (selector, missing = "") => {
    const control = section.current?.querySelector(selector);
    show(control ? "" : missing);
    control?.scrollIntoView?.({ block: "center" });
    control?.focus({ preventScroll: true });
  };
  usePageAction(
    simulatorAppsAction,
    () => reveal(".bridge-ios-apps [role='switch']"),
    ready,
  );
  usePageAction(
    appleTeamAction,
    () => reveal(".bridge-iphone-team select", "team"),
    ready,
  );
  usePageAction(
    foundIphonesAction,
    () => reveal(".bridge-iphones-found", "found-iphones"),
    ready,
  );
  const addableIphone = firstAddableIphone(list, devices);
  usePageAction(
    iphoneAddAction,
    () =>
      addableIphone
        ? setAsking({ kind: "add-iphone", ...addableIphone })
        : show("iphone"),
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
  const onTarget = target
    ? devices.filter(
        (device) =>
          device.kind === "phone" &&
          device.place?.kind === "bridge" &&
          device.place.id === target.id,
      )
    : [];
  const phones = onTarget.filter((device) => !isIphone(device));
  const iphones = onTarget.filter(isIphone);
  const simulators = target ? unpairSimulators(target, devices) : null;
  const unpairText = text.unpairDialog;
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
      {nothing === "phone" && !addable && (
        <p className="field-description" role="status">
          {text.nothingToAdd}
        </p>
      )}
      {nothing === "simulator" && !addableSimulator && (
        <p className="field-description" role="status">
          {text.simulators.nothingToAdd}
        </p>
      )}
      {nothing === "iphone" && !addableIphone && (
        <p className="field-description" role="status">
          {text.iphones.nothingToAdd}
        </p>
      )}
      {nothing === "team" && (
        <p className="field-description" role="status">
          {text.iphones.noTeamSelect}
        </p>
      )}
      {nothing === "found-iphones" && (
        <p className="field-description" role="status">
          {text.iphones.noFound}
        </p>
      )}
      {nothing === "create" && !macs.length && (
        <p className="field-description" role="status">
          {copy.createSimulatorDialog.nothing}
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
              onAddSimulator={(simulator) =>
                setAsking({ kind: "add-simulator", bridge, simulator })
              }
              onCreate={() => setAsking({ kind: "create", bridge })}
              onRetry={() =>
                void bridges
                  .prepareIos(bridge.id)
                  .catch((failure) =>
                    setError({ id: bridge.id, message: failure.message }),
                  )
              }
              onApps={(allowed) => {
                setError(null);
                void bridges
                  .setSimulatorApps(bridge.id, allowed)
                  .catch((failure) =>
                    setError({ id: bridge.id, message: failure.message }),
                  );
              }}
              onAddIphone={(iphone) => setAsking({ kind: "add-iphone", bridge, iphone })}
              onTeam={(team) => {
                setError(null);
                void bridges
                  .setIosTeam(bridge.id, team)
                  .catch((failure) =>
                    setError({ id: bridge.id, message: failure.message }),
                  );
              }}
              onRetryIphone={() => {
                setError(null);
                void bridges
                  .prepareIphones(bridge.id)
                  .then((answer) => {
                    // The Mac builds only for an iPhone that is ready and connected
                    // by cable: without one nothing happened, and the row says so.
                    if (!["downloading", "building"].includes(answer?.wda?.state))
                      setError({ id: bridge.id, message: text.iphones.retryWaits });
                  })
                  .catch((failure) =>
                    setError({ id: bridge.id, message: failure.message }),
                  );
              }}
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
      {asking?.kind === "add-simulator" && (
        <AddSimulatorDialog
          simulator={asking.simulator}
          add={(name) => bridges.addSimulator(target.id, asking.simulator.udid, name)}
          close={close}
        />
      )}
      {asking?.kind === "add-iphone" && (
        <AddIphoneDialog
          iphone={asking.iphone}
          add={(name) => bridges.addIphone(target.id, asking.iphone.udid, name)}
          close={close}
        />
      )}
      {asking?.kind === "create" && (
        <CreateSimulatorDialog
          macs={macs}
          all={list}
          bridge={target}
          devices={devices}
          create={createSimulator}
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
            unpairText.body,
            phones.length
              ? unpairText.phones(phones.map((device) => device.name).join(", "))
              : "",
            simulators.devices.length
              ? unpairText.simulators(simulators.devices.join(", "))
              : "",
            iphones.length
              ? unpairText[target.online ? "iphones" : "iphonesOffline"](
                  iphones.map((device) => device.name).join(", "),
                )
              : "",
            simulators.created.length
              ? unpairText.created(simulators.created.join(", "))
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
