import React, { useEffect, useRef, useState } from "react";
import ErrorMessage from "../../../components/ErrorMessage.jsx";
import StatusChip from "../../../components/StatusChip.jsx";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import RouteLink from "../../assistants/RouteLink.jsx";
import DevicesFrame from "../DevicesFrame.jsx";
import { codeText, userNames } from "../device-view.js";
import useDevices from "../useDevices.js";
import { DeviceKeys, DeviceText } from "./DeviceControls.jsx";
import DeviceScreen from "./DeviceScreen.jsx";
import DeviceTakeoverRequests from "./DeviceTakeoverRequests.jsx";
import { leaseClock, leaseSeconds } from "./device-stream.js";
import { deviceViewRoute, devicesRoute } from "../routes.js";
import useDeviceStream from "./useDeviceStream.js";
import "../devices.css";
import "./device-view.css";

const tones = {
  connecting: "working",
  live: "ok",
  starting: "working",
  stopping: "working",
  stopped: "idle",
  failed: "error",
  busy: "working",
  gone: "idle",
};
const nobody = { held: false, mine: false };

// The seconds left of a lease, counted here once a second between the server's
// states (`expiresAt` moves in steps as input renews the lease).
function useLeaseSeconds(expiresAt) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(expiresAt)) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  return leaseSeconds(expiresAt, now);
}

// A sentence around the lease's clock; the clock changes without being read out.
function LeaseText({ sentence, seconds }) {
  const [before, after] = sentence("\u0000").split("\u0000");
  return (
    <>
      {before}
      <span role="timer" aria-live="off" className="device-view-clock">
        {leaseClock(seconds ?? 0)}
      </span>
      {after}
    </>
  );
}

/**
 * The owner's live view of one device (/devices/<id>), in the manner of the
 * agent browser's (AgentBrowserView.jsx): the screen as the device's video, or from
 * the stream's pictures where this page cannot decode video, the device's state in
 * words, and the takeover. While the owner holds the device, agents and sessions
 * wait, the screen takes the owner's pointer (a live finger on the video; taps, long
 * presses and swipes on a picture), and the keys and the text field beside it type
 * on the device; the lease counts down and warns
 * before it ends. An iOS Simulator is shown in its own words (shut down, its Mac
 * offline) with the keys it has, and says when its screen is screenshots because
 * WebDriverAgent does not stream it yet. Opening the view never starts a device: a
 * stopped one offers **Start device** (**Start simulator**). `takeover` (from
 * ?takeover=1, an agent's or session's take-over link) never takes over by itself:
 * it brings the owner to the view, leaves the address at once, and puts the focus
 * on **Take over** as soon as that button is there. Taking over is always the
 * owner's own click. Opened from a session, an agent chat or a split view
 * (`returnTo` in `frame.route`, see ../routes.js), the back arrow returns there,
 * else to the device list; `sessions` names a session.
 */
export default function DeviceViewPage({ frame, deviceId, takeover = false, sessions }) {
  const { viewer: text } = copy;
  const devices = useDevices();
  const stream = useDeviceStream(deviceId);
  const listed = devices.view?.devices.find((device) => device.id === deviceId) ?? null;
  // A device the list does not know and the stream never showed does not exist.
  const missing = !stream.state && !!devices.view && !listed;
  const state = stream.state;
  const status = missing ? "gone" : (state?.status ?? "connecting");
  const name = state?.name || listed?.name || copy.title;
  const control = state?.control ?? nobody;
  const mine = control.mine && status === "live";
  const screen = state?.screen ?? stream.frame;
  const seconds = useLeaseSeconds(mine ? control.expiresAt : null);
  // An iOS Simulator of a paired Mac: it is there while its Mac is, and is booted
  // and shut down there.
  const simulator = listed?.kind === "simulator" || state?.platform === "ios";
  // A phone of a paired computer: it runs while it is there, and is never started.
  const phone = !simulator && (listed?.kind === "phone" || !!state?.presence);
  // An iPhone of a paired Mac: iOS like a simulator, a phone that is never started;
  // its screen shows only through WebDriverAgent, so its note says why it does not.
  const iphone = simulator && listed?.kind === "phone";
  const presence = state?.presence ?? listed?.presence ?? null;
  const away = (phone || simulator) && presence?.online === false;
  // A takeover that ended because the phone's computer went away says so.
  const [cut, setCut] = useState(false);
  const held = useRef(false);
  useEffect(() => {
    if (mine) {
      held.current = true;
      setCut(false);
    } else if (held.current) {
      held.current = false;
      if (away) setCut(true);
    }
    if (!away) setCut(false);
  }, [mine, away]);
  const [failure, setFailure] = useState("");
  const send = stream.send;
  const take = (move = false) => send({ type: "take", ...(move ? { move: true } : {}) });
  // The take-over link: remembered here and dropped from the address, so a reload
  // or a later visit only watches.
  const [asked, setAsked] = useState(takeover);
  const go = frame.go;
  // The page the view was opened from stays in the address.
  const returnTo = frame.route?.returnTo;
  useEffect(() => {
    if (!takeover) return;
    setAsked(true);
    go({ ...deviceViewRoute(deviceId), ...(returnTo ? { returnTo } : {}) }, true);
  }, [takeover, go, deviceId, returnTo]);
  // It shows the owner where to take over, once: the button gets the focus when it
  // is there. Nothing is sent for it.
  const takeButton = useRef(null);
  const offered = status === "live" && !mine;
  useEffect(() => {
    if (!asked) return;
    // This login controls the device already: there is nothing to point at.
    if (mine) return setAsked(false);
    if (!offered || !takeButton.current) return;
    takeButton.current.focus();
    setAsked(false);
  }, [asked, offered, mine]);
  const starting = devices.pending.has(`start:${deviceId}`);
  const start = () => {
    setFailure("");
    devices.start(deviceId).catch((error) => setFailure(error.message));
  };
  // What the connection has to say: a problem of its own (an alert), else its state.
  const linkAlert = Boolean(text.links[stream.error]);
  const linkText = text.links[stream.error] ?? text.links[stream.link] ?? "";
  const refusal = stream.error && !text.links[stream.error] ? codeText(stream.error) : "";
  const users = !mine ? userNames(listed?.recentUsers) : "";
  const own = iphone
    ? { ...text.simulator, ...text.iphone }
    : simulator
      ? text.simulator
      : text;
  const words =
    status === "failed"
      ? codeText(state?.failure?.code, state?.failure)
      : status === "live"
        ? text.noPicture
        : away
          ? iphone
            ? // An iPhone that is away says why in the screen's place: its Mac is
              // offline, or the reason (unplugged, not trusted, Developer Mode off).
              presence?.reason === "DEVICE_BRIDGE_OFFLINE"
              ? text.iphone.macOffline
              : presence?.reason
                ? codeText(presence.reason)
                : text.iphone.unavailable
            : simulator
              ? text.simulator.offline
              : text.phoneOffline
          : ["stopped", "starting", "stopping"].includes(status)
            ? own[status]
            : (text[status] ?? text.statuses[status]);
  // What shows a simulator's screen while WebDriverAgent does not stream it; an
  // iPhone has no screenshots, so its note says why its screen does not show.
  const driverNote =
    simulator && status === "live"
      ? (iphone
          ? {
              starting: text.iphone.driverStarting,
              locked: text.iphone.driverLocked,
              trust: text.iphone.driverTrust,
              automation: text.iphone.driverAutomation,
              "needs-usb": text.iphone.driverNeedsUsb,
              "in-use": text.iphone.driverInUse,
              failed: text.iphone.driverFailed,
            }
          : {
              preparing: text.simulator.driverPreparing,
              "in-use": text.simulator.driverInUse,
              failed: text.simulator.driverFailed,
            })[state?.driver]
      : null;
  return (
    <DevicesFrame frame={frame} title={name} view sessions={sessions}>
      <div className={`device-view${mine ? " controlling" : ""}`}>
        <div className="device-view-bar">
          <span role="status">
            <StatusChip tone={tones[status]}>
              {away && status !== "gone"
                ? copy.list.phoneStates.offline
                : text.statuses[status]}
            </StatusChip>
          </span>
          {users && <span className="device-view-users">{text.recentUsers(users)}</span>}
        </div>
        {linkText && status !== "gone" && (
          <p
            role={linkAlert ? "alert" : "status"}
            className={linkAlert ? "devices-alert device-view-note" : "device-view-note"}
          >
            {linkText}
          </p>
        )}
        {cut && (
          <p role="alert" className="devices-alert device-view-note">
            {own.takeoverOffline}
          </p>
        )}
        {away &&
          !iphone &&
          status !== "gone" &&
          presence.reason !== "DEVICE_BRIDGE_OFFLINE" && (
            <p role="status" className="device-view-note">
              {codeText(presence.reason)}
            </p>
          )}
        {driverNote && (
          <p role="status" className="device-view-note">
            {driverNote}
          </p>
        )}
        {status !== "gone" && (
          <DeviceTakeoverRequests
            device={{ id: deviceId, name }}
            requests={state?.takeoverRequests ?? listed?.takeoverRequests}
          />
        )}
        {(status === "live" || (asked && ["stopped", "failed"].includes(status))) && (
          <div className={`device-view-takeover${control.warning ? " warning" : ""}`}>
            <p role="status">
              {status !== "live" ? (
                text.takeoverWaits
              ) : mine ? (
                <LeaseText
                  sentence={control.warning ? text.controlWarning : text.controlMine}
                  seconds={seconds}
                />
              ) : control.held ? (
                text.controlOther
              ) : (
                text.watching
              )}
            </p>
            {status !== "live" ? null : mine ? (
              <>
                {control.warning && (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => send({ type: "extend" })}
                  >
                    {text.extend}
                  </button>
                )}
                <button
                  type="button"
                  className="button primary"
                  onClick={() => send({ type: "handBack" })}
                >
                  {text.handBack}
                </button>
              </>
            ) : control.held ? (
              // Another login of the owner's holds it: move control here.
              <button
                ref={takeButton}
                type="button"
                className="button secondary"
                onClick={() => take(true)}
              >
                {text.takeOverHere}
              </button>
            ) : (
              <button
                ref={takeButton}
                type="button"
                className="button primary"
                onClick={() => take()}
              >
                {text.takeOver}
              </button>
            )}
          </div>
        )}
        {/* By the picture, so a refused input is in view. */}
        <ErrorMessage error={refusal || failure} />
        <div className="device-view-stage">
          {status === "live" && (stream.image || stream.video) ? (
            <DeviceScreen
              image={stream.image}
              video={stream.video}
              canvas={stream.canvas}
              alt={text.screenAlt(name)}
              screen={screen}
              controlling={mine}
              input={send}
            />
          ) : (
            <div className="device-view-empty">
              <p role={status === "failed" ? "alert" : undefined}>{words}</p>
              {["stopped", "failed"].includes(status) &&
                !listed?.live &&
                !phone &&
                !iphone &&
                !away && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={starting}
                    onClick={start}
                  >
                    {starting ? text.startPending : own.start}
                  </button>
                )}
              {status === "gone" && (
                <RouteLink
                  className="button secondary"
                  route={devicesRoute()}
                  navigate={go}
                >
                  {text.backToList}
                </RouteLink>
              )}
            </div>
          )}
          {mine && <DeviceKeys input={send} keys={state?.keys} simulator={simulator} />}
        </div>
        {mine && (
          <DeviceText
            input={send}
            ios={iphone ? "iphone" : simulator ? "simulator" : null}
          />
        )}
        {mine && (
          <p className="field-description">
            {stream.video ? text.gesturesLive : text.gestures}
          </p>
        )}
        {phone && status === "live" && (
          <p className="field-description">{text.phoneLocked}</p>
        )}
      </div>
    </DevicesFrame>
  );
}
