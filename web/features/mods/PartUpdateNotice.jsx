import React from "react";
import { isPlainClick } from "../../components/link-click.js";
import { routePath } from "../../app/routes.js";
import { useAppNavigate, useCrossLink } from "../../app/cross-link.js";
import useLanguage from "../../lib/i18n/useLanguage.js";
import { modsCopy } from "../../lib/i18n/messages/mods.js";
import "./part-update-notice.css";

/**
 * One line per mod above a part of the app (`Part`'s `notice`): the mod has an override
 * of the part that was written for another version and is skipped, so the built-in part
 * shows. The link opens that mod's page.
 */
export default function PartUpdateNotice({ mods, part }) {
  useLanguage();
  const navigate = useAppNavigate();
  const crossLink = useCrossLink();
  const partName = modsCopy.detail.app.partNames[part] ?? part;
  return (
    <div className="part-update-notice">
      {mods.map(({ modId, modName }) => {
        const target = crossLink({ view: "mods", modId });
        return (
          <p key={modId}>
            <span>{modsCopy.partNotice.needsUpdate(modName, partName)}</span>{" "}
            <a
              href={routePath(target)}
              onClick={(event) => {
                if (!navigate || !isPlainClick(event)) return;
                event.preventDefault();
                navigate(target);
              }}
            >
              {modsCopy.partNotice.open}
            </a>
          </p>
        );
      })}
    </div>
  );
}
