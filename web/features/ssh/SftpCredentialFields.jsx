import React, { useId } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import Segmented from "../../components/Segmented.jsx";
import { sshCopy as copy } from "../../lib/i18n/messages/ssh.js";

/**
 * Sign-in choice, password and allowed folder of an SFTP host. `passwordNote` is the
 * one line under the password (saved, new, missing, or why the vault needs it again);
 * `passwordError` a refusal of the server that names the password, shown in its place.
 */
export default function SftpCredentialFields({
  draft,
  change,
  passwordNote,
  passwordError,
  passwordRequired,
  keySelect,
}) {
  const errorId = useId();
  return (
    <>
      <div className="ssh-field">
        <span>{copy.signIn}</span>
        <Segmented
          label={copy.signIn}
          value={draft.auth}
          onChange={(value) => change("auth", value)}
          options={[
            { value: "password", label: copy.signInPassword },
            { value: "key", label: copy.signInKey },
          ]}
        />
      </div>
      {draft.auth === "password" ? (
        <label>
          {copy.password}
          <input
            type="password"
            autoComplete="new-password"
            required={passwordRequired}
            maxLength={1024}
            value={draft.password}
            aria-describedby={passwordError ? errorId : undefined}
            onChange={(event) => change("password", event.target.value)}
          />
          {passwordError ? (
            <ErrorMessage as="small" id={errorId} error={passwordError} />
          ) : (
            <small className="ssh-action-hint">{passwordNote}</small>
          )}
        </label>
      ) : (
        keySelect
      )}
      <label>
        {copy.remoteRoot}
        <input
          type="text"
          maxLength={1024}
          placeholder="/srv/files"
          value={draft.remoteRoot}
          onChange={(event) => change("remoteRoot", event.target.value)}
        />
        <small className="ssh-action-hint">{copy.remoteRootHint}</small>
      </label>
    </>
  );
}
