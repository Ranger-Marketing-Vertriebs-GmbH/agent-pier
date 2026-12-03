import React, { useEffect, useId, useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import { ToggleRow } from "../../components/ListRow.jsx";
import api from "../../lib/api.js";
import useAsyncAction from "../../lib/useAsyncAction.js";
import { sshCopy } from "../../lib/i18n/messages/ssh.js";

/**
 * "Sessions may use my own SSH agent" (preference sessionsUseOwnSshAgent, on by
 * default): saved at once through PATCH /preferences, then the workspace state is
 * read again (`refresh`). `stored` is the saved value; the switch shows the asked
 * value until the state carries it, and the saved one again after a failed save.
 */
export default function SshOwnAgentSetting({ stored, refresh }) {
  const id = useId();
  const action = useAsyncAction();
  const [asked, setAsked] = useState(null);
  useEffect(() => {
    if (asked !== null && stored === asked) setAsked(null);
  }, [asked, stored]);
  const copy = sshCopy.vault;
  return (
    <section id="ssh-own-agent" className="ssh-own-agent">
      <GroupLabel id={`${id}-group`}>{copy.ownAgentGroup}</GroupLabel>
      <ListCard labelledBy={`${id}-group`}>
        <ToggleRow
          label={copy.ownAgentLabel}
          sub={copy.ownAgentSub}
          checked={asked ?? stored}
          disabled={action.busy}
          onChange={(on) => {
            setAsked(on);
            action.run(async () => {
              try {
                await api("/preferences", "PATCH", { sessionsUseOwnSshAgent: on });
              } catch (error) {
                setAsked(null);
                throw error;
              }
              // Saved; a failed state read only delays the push that shows it.
              try {
                await refresh?.();
              } catch {}
            });
          }}
        />
      </ListCard>
      <ErrorMessage error={action.error} />
    </section>
  );
}
