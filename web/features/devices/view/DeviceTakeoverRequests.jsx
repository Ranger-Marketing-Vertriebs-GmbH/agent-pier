import React, { useState } from "react";
import ErrorMessage from "../../../components/ErrorMessage.jsx";
import api from "../../../lib/api.js";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { refusalText } from "../device-view.js";

/** Who asks for a takeover, in a sentence, and why. */
export function requestText(request) {
  const { requests: text } = copy.viewer;
  const name = String(request?.name || request?.id || "");
  const who = request?.kind === "session" ? text.session(name) : text.agent(name);
  const reason = typeof request?.reason === "string" ? request.reason.trim() : "";
  return reason ? `${who} ${text.reason(reason)}` : who;
}

/**
 * The takeover requests on a device: which agent or session asks the owner to take
 * it over and why (`request_takeover`), with **Dismiss**, which drops every request
 * on the device (DELETE /api/devices/<id>/takeover-requests). `children` are further
 * actions beside it (the list's **Open**). Nothing while nobody asks; the server's
 * push removes the notice.
 */
export default function DeviceTakeoverRequests({ device, requests, children }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!requests?.length) return null;
  const dismiss = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/devices/${encodeURIComponent(device.id)}/takeover-requests`, "DELETE");
    } catch (failure) {
      setError(refusalText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="device-takeover-requests"
      role="group"
      aria-label={copy.viewer.requests.label}
    >
      <ul>
        {requests.map((request) => (
          <li key={`${request.kind}:${request.id}`}>{requestText(request)}</li>
        ))}
      </ul>
      <div className="device-takeover-requests-actions">
        {children}
        <button
          type="button"
          className="button secondary compact"
          aria-label={copy.viewer.requests.dismissNamed(device.name)}
          disabled={busy}
          onClick={dismiss}
        >
          {copy.viewer.requests.dismiss}
        </button>
      </div>
      <ErrorMessage error={error} />
    </div>
  );
}
