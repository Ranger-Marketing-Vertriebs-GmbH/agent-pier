import React, { useEffect, useRef } from "react";
import ConfirmDialog from "../../components/ConfirmDialog.jsx";
import Icon from "../../components/Icon.jsx";
import Modal from "../../components/Modal.jsx";
import StatusDot from "../../components/StatusDot.jsx";
import Switch from "../../components/Switch.jsx";
import api from "../api.js";
import { getLanguage } from "../i18n/index.js";
import useLanguage from "../i18n/useLanguage.js";
import useLiveTopic from "../live/useLiveTopic.js";
import { syncMods } from "./mod-loader.js";

// The guide has no Button component, only `.button` classes on a native <button>
// (docs/ui-guide.md, Buttons and icons): mods get them as `ui.Button`, `variant` one of
// primary, secondary, danger, destructive, text.
function Button({ variant = "secondary", compact = false, className = "", ...props }) {
  return React.createElement("button", {
    type: "button",
    ...props,
    className: ["button", variant, compact ? "compact" : "", className]
      .filter(Boolean)
      .join(" "),
  });
}

const ui = { Button, Modal, ConfirmDialog, Switch, StatusDot, Icon };

/**
 * Loads the running mods' web parts into the owner's app (owner app only): follows the
 * `mods` live topic and hands each update to `syncMods`. `navigate` is the app's route
 * navigation, used by `api.navigate`. Unmounting keeps the loaded mods: the owner app
 * leaves only with the page, and StrictMode's remount must not activate them again.
 */
export default function useModsRuntime(navigate) {
  const navigation = useRef(navigate);
  navigation.current = navigate;
  const { data } = useLiveTopic("mods", "/mods");
  useEffect(() => {
    if (!data || !Array.isArray(data.mods)) return;
    syncMods(data, {
      host: {
        React,
        ui,
        navigate: (route) => navigation.current?.(route),
        request: (path, method, body) => api(path, method, body),
        language: getLanguage,
        useLanguage,
        useTopic: (topicId) => {
          const { data: value, error, loading } = useLiveTopic(topicId);
          return { data: value, error, loading };
        },
      },
    });
  }, [data]);
}
