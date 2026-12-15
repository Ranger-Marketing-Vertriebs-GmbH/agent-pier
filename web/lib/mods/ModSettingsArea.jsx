import React from "react";
import GroupLabel from "../../components/GroupLabel.jsx";
import { modsCopy } from "../i18n/messages/mods.js";
import ModArea, { areaItems } from "./ModArea.js";
import { useModItems } from "./registry.js";

/** The "Mods" section at the end of the general settings tab; only while a mod adds to it. */
export default function ModSettingsArea() {
  const items = useModItems("area");
  if (!areaItems(items, "settings").length) return null;
  return (
    <>
      <GroupLabel id="settings-mods">{modsCopy.title}</GroupLabel>
      <div aria-labelledby="settings-mods" role="group">
        <ModArea name="settings" />
      </div>
    </>
  );
}
