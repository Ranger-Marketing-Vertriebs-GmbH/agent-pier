import React, { useId } from "react";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow from "../../components/ListRow.jsx";
import StatusDot from "../../components/StatusDot.jsx";
import { modsCopy } from "../../lib/i18n/messages/mods.js";
import { modsOff } from "../../lib/mods/mods-off.js";
import {
  MOD_ITEM_KINDS,
  modRegistry,
  useModFailures,
  useModItems,
} from "../../lib/mods/registry.js";
import { webPartView } from "./mods-model.js";

const tones = { loaded: "ok", failed: "error", off: "idle", disabled: "idle" };

// The mod's items of every registry kind, re-rendering when the registry changes.
function useModsItemsOf(modId) {
  const byKind = {};
  for (const kind of MOD_ITEM_KINDS)
    // eslint-disable-next-line react-hooks/rules-of-hooks -- the kinds are a fixed list
    byKind[kind] = useModItems(kind, modRegistry).filter((one) => one.modId === modId);
  return byKind;
}

/**
 * "In the app" of an installed mod with a web part: whether this tab loaded it, the
 * failures recorded for it (where and message, plain text) and what it registered.
 * It reads this tab's own state; the server knows nothing about it.
 */
export default function ModWebPart({ mod, enabledGlobally }) {
  const copy = modsCopy.detail.app;
  const id = useId();
  const items = useModsItemsOf(mod.id);
  const failures = useModFailures().filter((failure) => failure.modId === mod.id);
  const shown = webPartView(
    { enabled: Boolean(mod.enabled), off: modsOff(), enabledGlobally, failures, items },
    modsCopy,
  );
  return (
    <section aria-labelledby={`${id}-app`}>
      <GroupLabel id={`${id}-app`} as="h3" hint={copy.sub}>
        {copy.title}
      </GroupLabel>
      <ListCard labelledBy={`${id}-app`}>
        <ListRow
          label={
            <span className="mods-detail-status">
              <StatusDot tone={tones[shown.state]} />
              {shown.text}
            </span>
          }
        />
        {shown.failures.map((failure, index) => (
          // Written by the mod: plain text only.
          <ListRow
            key={index}
            status="error"
            label={copy.failure(failure.where, failure.message)}
          />
        ))}
        {shown.registered.map((entry) => (
          <ListRow key={entry.key} label={entry.label} sub={String(entry.count)} />
        ))}
      </ListCard>
      {shown.state === "loaded" && !shown.registered.length && (
        <p className="mods-muted">{copy.nothing}</p>
      )}
    </section>
  );
}
