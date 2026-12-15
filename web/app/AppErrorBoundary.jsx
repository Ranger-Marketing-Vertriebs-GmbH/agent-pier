import React, { useEffect, useState } from "react";
import useLanguage from "../lib/i18n/useLanguage.js";
import { UPDATE_EVENT, updateDetected } from "../lib/build-check.js";
import { appRecoveryCopy as copy } from "../lib/i18n/messages/app.js";
import { withModsOff } from "../lib/mods/mods-off.js";

export default class AppErrorBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <RecoveryView />;
  }
}

function RecoveryView() {
  useLanguage();
  const [updated, setUpdated] = useState(updateDetected);
  useEffect(() => {
    const show = () => setUpdated(true);
    window.addEventListener(UPDATE_EVENT, show);
    if (updateDetected()) setUpdated(true);
    return () => window.removeEventListener(UPDATE_EVENT, show);
  }, []);
  return (
    <main className="app-recovery" role="alert">
      <h1>{updated ? copy.updateTitle : copy.title}</h1>
      <p>{updated ? copy.updateDescription : copy.description}</p>
      <button
        className="button primary"
        type="button"
        onClick={() => window.location.reload()}
      >
        {copy.reload}
      </button>
      <a
        className="button secondary"
        href={withModsOff(window.location.href, window.location.href)}
      >
        {copy.reloadWithoutMods}
      </a>
    </main>
  );
}
