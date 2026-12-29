import React, { useId, useState } from "react";
import ConfirmDialog from "../../../components/ConfirmDialog.jsx";
import ErrorMessage from "../../../components/ErrorMessage.jsx";
import GroupLabel from "../../../components/GroupLabel.jsx";
import ListCard from "../../../components/ListCard.jsx";
import ListRow from "../../../components/ListRow.jsx";
import api from "../../../lib/api.js";
import { formatBytes } from "../../../lib/format-bytes.js";
import { locale } from "../../../lib/i18n/index.js";
import { serverText } from "../../../lib/server-messages.js";
import { openCodeCopiesCopy as copy } from "../../../lib/i18n/messages/accounts.js";
import { commonCopy } from "../../../lib/i18n/messages/common.js";
import useLiveTopic from "../../../lib/live/useLiveTopic.js";
import { exactTime } from "../../artifacts/artifact-presentation.js";

/** The live topic of the copies listed with an account. */
export const openCodeCopiesTopicId = (accountId) => `account.opencodeCopies:${accountId}`;

/**
 * The copies of OpenCode 1 data listed with an OpenCode account, each deletable, and
 * why the last copy failed. An account with neither shows nothing, except where the
 * search points (`always`).
 */
export default function OpenCodeDataCopies({ account, always = false }) {
  const id = useId();
  const { data, error, written } = useLiveTopic(openCodeCopiesTopicId(account.id));
  const [asked, setAsked] = useState(null);
  const copies = data?.copies ?? [];
  const failure = data?.problem;
  if (!copies.length && !failure && !(always && (data || error))) return null;
  const date = (entry) => exactTime(entry.createdAt, locale);
  const owner = (entry) => entry.account ?? account.name;
  return (
    <section className="accounts-detail-group" aria-labelledby={`${id}-copies`}>
      <GroupLabel id={`${id}-copies`}>{copy.title}</GroupLabel>
      <p className="field-description">{copy.description}</p>
      {copies.length ? (
        <ListCard labelledBy={`${id}-copies`}>
          {copies.map((entry) => (
            <ListRow
              key={entry.id}
              label={copy.copiedAt(date(entry))}
              sub={owner(entry)}
              value={formatBytes(entry.bytes, locale)}
              onDelete={() => setAsked(entry)}
              deleteLabel={copy.deleteLabel(date(entry))}
            />
          ))}
        </ListCard>
      ) : (
        data && <p className="accounts-note">{copy.empty}</p>
      )}
      {failure && (
        <ErrorMessage
          error={[
            failure.account,
            serverText(failure.message, failure.messageKey, failure.messageArgs),
          ]
            .filter(Boolean)
            .join(": ")}
        />
      )}
      {error && !data && <ErrorMessage error={copy.loadFailed} />}
      {asked && (
        <ConfirmDialog
          title={copy.deleteTitle(date(asked))}
          body={copy.deleteBody(owner(asked), formatBytes(asked.bytes, locale))}
          confirmLabel={commonCopy.delete}
          destructive
          onCancel={() => setAsked(null)}
          onConfirm={async () => {
            await api(
              `/accounts/${encodeURIComponent(account.id)}/opencode-copies/${encodeURIComponent(asked.id)}`,
              "DELETE",
            );
            await written();
            setAsked(null);
          }}
        />
      )}
    </section>
  );
}
