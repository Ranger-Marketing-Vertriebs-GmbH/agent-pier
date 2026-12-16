import React, { useId, useSyncExternalStore } from "react";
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
  useModLoaded,
} from "../../lib/mods/registry.js";
import { webPartView } from "./mods-model.js";

const tones = {
  loading: "idle",
  loaded: "ok",
  failed: "error",
  off: "idle",
  disabled: "idle",
};

// The mod's items of every registry kind, from one subscription: a new snapshot is
// taken only when the registry changed (the lists are stable between changes).
const snapshot = new Map();
function readItemsOf(modId) {
  const lists = MOD_ITEM_KINDS.map((kind) => modRegistry.list(kind));
  const last = snapshot.get(modId);
  if (last && lists.every((list, index) => list === last.lists[index])) return last.value;
  const value = Object.fromEntries(
    MOD_ITEM_KINDS.map((kind, index) => [
      kind,
      lists[index].filter((one) => one.modId === modId),
    ]),
  );
  // Conflicts compare with the part overrides of every mod.
  value.allParts = lists[MOD_ITEM_KINDS.indexOf("part")];
  snapshot.set(modId, { lists, value });
  return value;
}
const useModsItemsOf = (modId) =>
  useSyncExternalStore(modRegistry.subscribe, () => readItemsOf(modId));

/**
 * "In the app" of an installed mod with a web part: whether this tab loaded it, the
 * failures recorded for it (where and message, plain text) and what it registered.
 * It reads this tab's own state; the server knows nothing about it.
 */
export default function ModWebPart({ mod, enabledGlobally, openDocs }) {
  const copy = modsCopy.detail.app;
  const id = useId();
  const { allParts, ...items } = useModsItemsOf(mod.id);
  const loaded = useModLoaded(mod.id);
  const failures = useModFailures().filter((failure) => failure.modId === mod.id);
  const shown = webPartView(
    {
      enabled: Boolean(mod.enabled),
      off: modsOff(),
      enabledGlobally,
      loaded,
      failures,
      items,
      allParts,
    },
    modsCopy,
  );
  return (
    <section aria-labelledby={`${id}-app`}>
      <GroupLabel
        id={`${id}-app`}
        as="h3"
        hint={copy.sub}
        action={
          openDocs && {
            label: modsCopy.docs.aboutParts,
            onClick: () => openDocs("parts"),
          }
        }
      >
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
        {shown.parts.map((entry) => (
          <ListRow key={entry.key} label={entry.label} sub={entry.note ?? undefined} />
        ))}
        {shown.registered.map((entry) => (
          <ListRow key={entry.key} label={entry.label} sub={String(entry.count)} />
        ))}
      </ListCard>
      {shown.state === "loaded" && !shown.registered.length && !shown.parts.length && (
        <p className="mods-muted">{copy.nothing}</p>
      )}
    </section>
  );
}
