import React, { useEffect, useRef } from "react";
import Button from "../../components/Button.jsx";
import Icon from "../../components/Icon.jsx";
import StatusDot from "../../components/StatusDot.jsx";
import Switch from "../../components/Switch.jsx";
import api from "../api.js";
import { getLanguage } from "../i18n/index.js";
import useLanguage from "../i18n/useLanguage.js";
import useLiveTopic from "../live/useLiveTopic.js";
import { applyIcons } from "./icons.js";
import { applyMessages } from "./messages.js";
import { ConfirmDialog, Modal } from "./ModDialogs.jsx";
import { settledWithoutList, syncMods } from "./mod-loader.js";
import { modsOff } from "./mods-off.js";
import { modRegistry } from "./registry.js";
import { applyTokens } from "./tokens.js";
import { createWebReporter, revisionOf } from "./web-reports.js";

// Modal and ConfirmDialog open in a portal, outside the markup around a mod's component.
const ui = { Button, Modal, ConfirmDialog, Switch, StatusDot, Icon };

// Failures and loads of web parts go to each mod's log on the server (mod_logs).
const reporter = createWebReporter({
  send: (modId, body) =>
    api(`/mods/${encodeURIComponent(modId)}/web-failures`, "POST", body),
});
// mod id -> active revision, from the last `mods` topic data.
let revisions = new Map();
const reportFailures = () => reporter.failures(modRegistry.failures(), revisions);

// Applies the mods' tokens, icons and texts now and on every registry change, so
// clearing a mod (disabled, updated, failed) restores the original look without a reload.
function applyOverrides() {
  applyTokens(modRegistry.list("token"), document.documentElement);
  applyIcons(modRegistry.list("icon"));
  applyMessages(modRegistry.list("message"), (modId, message) =>
    modRegistry.fail(modId, "messages.override", new Error(message)),
  );
}

/**
 * Loads the running mods' web parts into the owner's app (owner app only): follows the
 * `mods` live topic and hands each update to `syncMods`. `navigate` is the app's route
 * navigation, used by `api.navigate`. Unmounting keeps the loaded mods: the owner app
 * leaves only with the page, and StrictMode's remount must not activate them again.
 */
export default function useModsRuntime(navigate) {
  const navigation = useRef(navigate);
  navigation.current = navigate;
  const { data, error } = useLiveTopic("mods", "/mods");
  useEffect(() => {
    applyOverrides();
    const stopOverrides = modRegistry.subscribe(applyOverrides);
    const stopReports = modRegistry.subscribe(reportFailures);
    return () => {
      stopOverrides();
      stopReports();
    };
  }, []);
  useEffect(() => {
    if (settledWithoutList({ data, error, off: modsOff() })) modRegistry.markSynced();
    if (!data || !Array.isArray(data.mods)) return;
    revisions = new Map(
      data.mods
        .map((mod) => [mod?.id, revisionOf(mod?.web?.entry)])
        .filter(([, revision]) => revision),
    );
    reportFailures();
    syncMods(data, {
      host: {
        React,
        ui,
        navigate: (route) => navigation.current?.(route),
        request: (path, method, body) => api(path, method, body),
        onLoaded: (record) => reporter.loaded(record.id, revisionOf(record.web?.entry)),
        language: getLanguage,
        useLanguage,
        useTopic: (topicId) => {
          const { data: value, error, loading } = useLiveTopic(topicId);
          return { data: value, error, loading };
        },
      },
    });
  }, [data, error]);
}
