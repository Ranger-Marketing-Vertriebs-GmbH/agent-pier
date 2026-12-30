import React, { useId, useState } from "react";
import ConfirmDialog from "../../components/ConfirmDialog.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow from "../../components/ListRow.jsx";
import { Pagination, usePagination } from "../../components/Pagination.jsx";
import { heldExtensionsCopy as copy } from "../../lib/i18n/messages/sharing.js";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import { names } from "../../lib/providers.js";
import ExtensionHint from "./ExtensionHint.jsx";

/** The live topic of what a CLI's sandboxed accounts hold back. */
export const heldExtensionsTopicId = (accountId) => `account.heldExtensions:${accountId}`;

/**
 * What sandboxed sessions added or changed in their account's extensions. No other
 * account gets it until the owner takes it over here; discarding gives the account the
 * shared version back. Shown on every tab while an account of the CLI has the mark.
 */
export default function HeldExtensions({ account, request }) {
  const id = useId();
  const { data, written } = useLiveTopic(heldExtensionsTopicId(account.id));
  const [asked, setAsked] = useState(null);
  const accounts = data?.accounts ?? [];
  const entries = accounts.flatMap((from) =>
    from.entries.map((entry) => ({ ...entry, from })),
  );
  const paging = usePagination(entries, account.id);
  if (!accounts.length) return null;
  const cli = names[account.tool] || account.tool;
  const more = accounts.reduce((sum, item) => sum + item.total - item.entries.length, 0);
  const runs = (entry) =>
    entry.detail &&
    [entry.detail, entry.argumentCount && copy.arguments(entry.argumentCount)]
      .filter(Boolean)
      .join(", ");
  async function decide(action, { from, id: entryId, hash }) {
    try {
      await request(
        `/accounts/${encodeURIComponent(account.id)}/extensions/held/${action}`,
        "POST",
        { accountId: from.accountId, entryId, hash },
      );
    } finally {
      // Also after a refusal: the entry changed since it was shown.
      await written();
    }
    setAsked(null);
  }
  const { action, entry } = asked ?? {};
  const label = entry && copy.entry(copy.kinds[entry.kind], entry.name);
  return (
    <section className="extension-held" aria-labelledby={`${id}-held`}>
      <GroupLabel as="h3" id={`${id}-held`}>
        {copy.title}
      </GroupLabel>
      <ExtensionHint>
        <p>{copy.description(accounts.map((item) => item.name).join(", "), cli)}</p>
        {!entries.length && !accounts.some((item) => item.unreadable) && (
          <p>{copy.empty}</p>
        )}
      </ExtensionHint>
      {accounts
        .filter((item) => item.unreadable)
        .map((item) => (
          <ErrorMessage key={item.accountId} error={copy.unreadable(item.name)} />
        ))}
      {entries.length > 0 && (
        <ListCard labelledBy={`${id}-held`}>
          {paging.items.map((item) => (
            <ListRow
              key={`${item.from.accountId}:${item.id}`}
              label={copy.entry(copy.kinds[item.kind], item.name)}
              sub={[item.from.name, item.replaces ? copy.changed : copy.added, runs(item)]
                .filter(Boolean)
                .join(" · ")}
              value={copy.takeOver}
              onClick={() => setAsked({ action: "take-over", entry: item })}
              onDelete={() => setAsked({ action: "discard", entry: item })}
              deleteLabel={copy.discardLabel(item.name, item.from.name)}
            />
          ))}
        </ListCard>
      )}
      <Pagination paging={paging} label={copy.title} />
      {more > 0 && <ExtensionHint>{copy.more(more)}</ExtensionHint>}
      {asked && (
        <ConfirmDialog
          title={
            action === "discard" ? copy.discardTitle(label) : copy.takeOverTitle(label)
          }
          body={
            action === "discard"
              ? copy.discardBody(entry.from.name, entry.replaces)
              : [
                  copy.takeOverBody(entry.from.name, cli),
                  entry.replaces && copy.replaces,
                  runs(entry) && copy.runs(runs(entry)),
                  entry.environmentKeys?.length > 0 &&
                    copy.environment(entry.environmentKeys.join(", ")),
                  copy.check(entry.from.folder),
                  entry.inAccount && copy.inAccount,
                ]
          }
          confirmLabel={action === "discard" ? copy.discard : copy.takeOver}
          destructive={action === "discard"}
          focusCancel
          onCancel={() => setAsked(null)}
          onConfirm={() => decide(action, entry)}
        />
      )}
    </section>
  );
}
