import React from "react";
import Button from "../../components/Button.jsx";
import useLanguage from "../../lib/i18n/useLanguage.js";
import { modsCopy } from "../../lib/i18n/messages/mods.js";
import { modsOff, turnModsOn, withoutModsOff } from "../../lib/mods/mods-off.js";
import "./mods-off-banner.css";

/**
 * Shown on every page of the owner's app while mods are off in this browser tab
 * (`?mods=off`). **Turn mods on** switches them on and reloads the page without the
 * parameter, so the loader starts clean.
 */
export default function ModsOffBanner() {
  useLanguage();
  if (!modsOff()) return null;
  const turnOn = () => {
    turnModsOn();
    window.location.replace(withoutModsOff(window.location.href, window.location.href));
  };
  return (
    <div className="mods-off-banner" role="status">
      <span>{modsCopy.banner.message}</span>
      <Button compact onClick={turnOn}>
        {modsCopy.banner.turnOn}
      </Button>
    </div>
  );
}
