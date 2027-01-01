import React, { useId, useRef } from "react";
import AddPicker from "../../components/AddPicker.jsx";
import Icon from "../../components/Icon.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow from "../../components/ListRow.jsx";
import { MAX_RULE_AUTHORS } from "../../../server/features/tickets/ticket.js";
import { labelRuleDialogCopy as copy } from "../../lib/i18n/messages/ticket-rules.js";
import useResource from "../../lib/useResource.js";
import { authorCandidate, authorCandidates } from "./ticket-rules.js";

/**
 * "Only issues by" of a GitHub label rule: the chosen accounts and a field that offers
 * the repository's people and the creators of `tickets`, and takes any other login as
 * typed. Without GitHub's list the field works by typing and says so. `onTyped` hands
 * the dialog the text that is typed but not added yet.
 */
export default function LabelRuleAuthors({
  projectId,
  authors,
  onChange,
  onTyped,
  tickets,
}) {
  const headingId = useId();
  const root = useRef(null);
  const list = useResource(
    `/tickets/projects/${encodeURIComponent(projectId)}/rule-authors`,
  );
  const full = authors.length >= MAX_RULE_AUTHORS;
  const candidates = authorCandidates(list.data?.authors, tickets, {
    repository: copy.authorInRepository,
    issue: copy.authorOfIssue,
  });
  return (
    <div className="sequence-start-field" ref={root} tabIndex={-1}>
      <span id={headingId}>{copy.authors}</span>
      <ListCard labelledBy={headingId}>
        {authors.map((login) => (
          <ListRow key={login} label={login}>
            <button
              type="button"
              className="list-row-icon-button"
              aria-label={copy.authorRemove(login)}
              onClick={() => {
                // The button that had the focus goes away with its row.
                root.current?.focus({ preventScroll: true });
                onChange(authors.filter((other) => other !== login));
              }}
            >
              <Icon name="close" />
            </button>
          </ListRow>
        ))}
        <AddPicker
          typeLabel={copy.authorType}
          candidates={candidates}
          granted={authors.map((login) => login.toLowerCase())}
          grantedLabel={copy.authorSelected}
          custom={authorCandidate}
          onQuery={onTyped}
          direct
          disabled={full}
          onAdd={(items) => onChange([...authors, ...items.map((item) => item.name)])}
        />
      </ListCard>
      <small className="field-description">
        {authors.length ? copy.authorsLimited : copy.authorsOpen}
        {full && ` ${copy.authorsFull(MAX_RULE_AUTHORS)}`}
      </small>
      {(list.error || list.data?.code) && (
        <small className="field-description" role="status">
          {copy.authorsFailed}
        </small>
      )}
    </div>
  );
}
