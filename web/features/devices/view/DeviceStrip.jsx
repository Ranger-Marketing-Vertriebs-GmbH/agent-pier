import React from "react";
import ListCard from "../../../components/ListCard.jsx";
import ListRow from "../../../components/ListRow.jsx";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { useCrossLink } from "../../../app/cross-link.js";
import RouteLink from "../../assistants/RouteLink.jsx";
import { devicesInUse } from "../device-view.js";
import useAgentDevices from "../useAgentDevices.js";
import useSessionDevices, { useAssignableDevices } from "../useSessionDevices.js";
import { deviceViewRoute } from "./device-view-route.js";
import "../../previews/previews.css";

// One row per device: its name, what it is doing here, and the way to its view. A
// device whose agent or session asks for a takeover opens with **Take over** in
// focus; taking over is the owner's click in the view. The view's back arrow returns
// to the chat or session the strip is on.
function DeviceStripRows({ devices, navigate }) {
  const { viewer: text } = copy;
  const crossLink = useCrossLink();
  return (
    <ListCard label={text.strip.label}>
      {devices.map((device) => {
        const asks = device.takeoverRequested === true;
        return (
          <ListRow
            key={device.id}
            label={device.name}
            sub={[
              asks ? text.strip.asks : text.strip.inUse,
              device.held ? text.strip.held : "",
              copy.list.states[device.state] ?? "",
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <RouteLink
              className={`button compact ${asks ? "primary" : "secondary"}`}
              route={crossLink(deviceViewRoute(device.id, { takeover: asks }))}
              navigate={navigate}
              aria-label={
                asks ? text.takeOverNamed(device.name) : text.openNamed(device.name)
              }
            >
              {asks ? text.takeOver : text.open}
            </RouteLink>
          </ListRow>
        );
      })}
    </ListCard>
  );
}

/**
 * The Android devices an agent works with, as a strip under its chat's header, like
 * the previews (PreviewStrip.jsx): the devices the agent used since AgentPier started
 * and the one it asks the owner to take over (`agent.devices:<id>`, `usedAt` and
 * `takeoverRequested`). Nothing while there is none, and nothing is read on a host
 * without devices.
 */
export function AgentDeviceStrip({ agentId, navigate }) {
  const { access } = useAgentDevices(agentId);
  const devices = devicesInUse(access);
  if (!devices.length) return null;
  return (
    <section
      className="agent-preview-strip agent-device-strip"
      aria-label={copy.viewer.strip.label}
    >
      <DeviceStripRows devices={devices} navigate={navigate} />
    </section>
  );
}

/**
 * The same for a coding session, beside its previews (SessionPreviews.jsx): nothing
 * while the session used no device and asks for none (`session.devices:<id>`).
 */
export function SessionDeviceStrip({ sessionId, navigate }) {
  const offered = useAssignableDevices() !== null;
  const { data } = useSessionDevices(offered ? sessionId : null);
  const devices = devicesInUse(data);
  if (!devices.length) return null;
  return (
    <details className="session-previews session-devices-strip">
      <summary>{copy.viewer.strip.label}</summary>
      <section className="session-previews-panel" aria-label={copy.viewer.strip.label}>
        <DeviceStripRows devices={devices} navigate={navigate} />
      </section>
    </details>
  );
}
