import React, { lazy, Suspense, useState } from "react";
import Sheet from "../../components/Sheet.jsx";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import { artifactCopy } from "../../lib/i18n/messages/artifacts.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { devicesCopy } from "../../lib/i18n/messages/devices.js";
import { previewCopy } from "../../lib/i18n/messages/previews.js";
import { devicesInUse } from "../devices/device-view.js";
import useSessionDevices, { useAssignableDevices } from "../devices/useSessionDevices.js";

const PreviewRows = lazy(() => import("../previews/PreviewRows.jsx"));
const DeviceStripRows = lazy(() =>
  import("../devices/view/DeviceStrip.jsx").then((module) => ({
    default: module.DeviceStripRows,
  })),
);
const SessionArtifacts = lazy(() => import("../artifacts/SessionArtifacts.jsx"));

/**
 * A phone's header has no room for a session's previews, the Android devices it works
 * with and its artifacts, which the desktop header shows as dropdowns
 * (SessionPreviews.jsx, DeviceStrip.jsx, SessionArtifacts.jsx). There they are entries
 * of the header's ⋯ menu (`items`), each opening a bottom sheet (`sheets`) with the
 * same rows. Previews and devices are listed only while the session has some.
 * `devices` says whether a device is in use and whether one asks for a takeover, for
 * the chat's status line at the composer; `openDevices` opens their sheet.
 */
export default function useSessionExtras({ session, enabled, navigate, returnTo }) {
  const [open, setOpen] = useState(null);
  const previewTopic = useLiveTopic(enabled ? "previews" : null);
  const previews = (previewTopic.data?.previews || []).filter(
    (preview) => preview.owner?.sessionId === session.id,
  );
  const offered = useAssignableDevices(enabled) !== null;
  const access = useSessionDevices(enabled && offered ? session.id : null);
  const inUse = devicesInUse(access.data);
  if (!enabled) return { items: [], sheets: null, devices: null, openDevices: null };
  const entries = [
    previews.length && { id: "previews", label: previewCopy.title },
    inUse.length && { id: "devices-in-use", label: devicesCopy.viewer.strip.label },
    { id: "artifacts", label: artifactCopy.title },
  ].filter(Boolean);
  const shown = entries.find((entry) => entry.id === open);
  const close = () => setOpen(null);
  const sheets = shown && (
    <Sheet open title={shown.label} onCancel={close} className="session-extras-sheet">
      {/* A row's link leaves this page or opens a viewer: the sheet has done its job. */}
      <div
        className="session-extras-sheet-body"
        onClick={(event) => event.target.closest?.("a") && close()}
      >
        <Suspense fallback={null}>
          {shown.id === "previews" && (
            <PreviewRows
              previews={previews}
              serve={previewTopic.data?.serve}
              onStop={() => previewTopic.written()}
            />
          )}
          {shown.id === "devices-in-use" && (
            <DeviceStripRows devices={inUse} navigate={navigate} />
          )}
          {shown.id === "artifacts" && (
            <SessionArtifacts
              key={session.id}
              sessionId={session.id}
              returnTo={returnTo}
              navigate={navigate}
            />
          )}
        </Suspense>
      </div>
      <div className="sheet-actions">
        <button type="button" className="button secondary" onClick={close}>
          {commonCopy.close}
        </button>
      </div>
    </Sheet>
  );
  return {
    items: entries.map((entry) => ({ ...entry, run: () => setOpen(entry.id) })),
    sheets,
    devices: inUse.length
      ? { asks: inUse.some((device) => device.takeoverRequested === true) }
      : null,
    openDevices: () => setOpen("devices-in-use"),
  };
}
