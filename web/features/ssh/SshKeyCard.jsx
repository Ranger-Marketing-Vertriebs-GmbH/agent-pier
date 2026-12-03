import React, { useId, useState } from "react";
import ConfirmDialog from "../../components/ConfirmDialog.jsx";
import { saveBlob } from "../../lib/standalone.js";
import { observeBuild } from "../../lib/build-check.js";
import api, { apiError } from "../../lib/api.js";
import SshCopy from "./SshCopy.jsx";
import { sshCopy as copy } from "../../lib/i18n/messages/ssh.js";
import { sshProjectCopy as projectCopy } from "../../lib/i18n/messages/ssh-projects.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
// The command an administrator runs to take every key out of the vault (scripts/vault.mjs).
const exportCommand = "npm run vault -- export";

/**
 * One SSH key. In vault mode (`vaultMode`, only from a loaded ssh.vault value) the
 * private key cannot be downloaded; `preVault` and `needsAttention` rows carry a badge
 * with what to do.
 */
export default function SshKeyCard({
  sshKey,
  project,
  edited,
  removed,
  vaultMode = false,
}) {
  const [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const inUse = sshKey.hosts.length > 0;
  const deleteReason = useId();
  return (
    <article className="ssh-card">
      <h2>{sshKey.name}</h2>
      <p className="ssh-owner-badge">
        {projectCopy.owner}: {project?.name || projectCopy.global}
      </p>
      {(sshKey.preVault || sshKey.needsAttention) && (
        <div className="ssh-vault-marks">
          <p className="ssh-vault-badges">
            {sshKey.preVault && <span className="badge">{copy.vault.preVault}</span>}
            {sshKey.needsAttention && (
              <span className="badge ssh-badge-warning">{copy.vault.needsAttention}</span>
            )}
          </p>
          {sshKey.preVault && (
            <p className="field-description">{copy.vault.preVaultHint}</p>
          )}
          {sshKey.needsAttention && (
            <p className="field-description">{copy.vault.needsAttentionHint}</p>
          )}
        </div>
      )}
      <details className="ssh-detail-section">
        <summary>{copy.keyFingerprint}</summary>
        <code className="ssh-fingerprint">{sshKey.fingerprint}</code>
      </details>
      <SshCopy label={copy.publicKey} text={sshKey.publicKey} button={copy.copyKey} />
      <p>{copy.publicKeyHint}</p>
      {vaultMode ? (
        <div className="ssh-vault-export">
          <p>{copy.vault.noDownload}</p>
          <code>{exportCommand}</code>
        </div>
      ) : (
        <p>{projectCopy.downloadHint}</p>
      )}
      <p>
        {inUse
          ? `${copy.keyInUse}: ${sshKey.hosts.map((host) => host.name).join(", ")}`
          : copy.keyUnused}
      </p>
      <div className="ssh-actions">
        <button className="button" disabled={busy} onClick={() => edited(sshKey)}>
          {copy.edit}
        </button>
        {!vaultMode && (
          <button
            className="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const response = observeBuild(
                  await fetch(`/api/ssh-keys/${encodeURIComponent(sshKey.id)}/download`, {
                    method: "POST",
                  }),
                );
                if (!response.ok) throw await apiError(response);
                // The share sheet in a standalone app (lib/standalone.js).
                await saveBlob(await response.blob(), `agentpier-${sshKey.id}.key`);
              } catch (err) {
                setError(err.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {projectCopy.download}
          </button>
        )}
        <button
          className="button"
          disabled={busy || inUse}
          aria-describedby={inUse ? deleteReason : undefined}
          onClick={() => setConfirm(true)}
        >
          {commonCopy.delete}
        </button>
      </div>
      {/* A disabled Delete says why: hosts still use the key. */}
      {inUse && (
        <p id={deleteReason} className="field-description">
          {copy.keyDeleteBlocked(sshKey.hosts.length)}
        </p>
      )}
      {confirm && (
        <ConfirmDialog
          destructive
          title={copy.keyDeleteTitle(sshKey.name)}
          body={copy.keyDeleteHint}
          confirmLabel={copy.confirmDelete}
          onCancel={() => setConfirm(false)}
          onConfirm={async () => {
            await api(`/ssh-keys/${encodeURIComponent(sshKey.id)}`, "DELETE");
            setConfirm(false);
            removed(sshKey.id);
          }}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">{copy.busy}</p>}
    </article>
  );
}
