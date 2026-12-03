import React from "react";
import Modal from "../../components/Modal.jsx";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { sshCopy } from "../../lib/i18n/messages/ssh.js";
import SshCopy from "./SshCopy.jsx";

/** The command `vault.setupCommand` read-only, with its copy action. */
function SetupCommand({ command }) {
  return (
    <SshCopy
      label={sshCopy.vault.setupCommand}
      text={command}
      button={sshCopy.copyCommand}
    />
  );
}

/**
 * Set up vault: the command from the server, what it needs (sudo, a terminal on the
 * computer AgentPier runs on) and what follows (a restart moves the keys; older keys
 * stay marked).
 */
export function SshVaultSetupDialog({ command, close }) {
  const copy = sshCopy.vault;
  return (
    <Modal
      title={copy.setupTitle}
      className="ssh-dialog"
      close={close}
      footer={
        <button type="button" className="button secondary" onClick={close}>
          {commonCopy.close}
        </button>
      }
    >
      <p>{copy.setupIntro}</p>
      <SetupCommand command={command} />
      <p>{copy.setupRestart}</p>
      <p className="field-description">{copy.setupPreVault}</p>
    </Modal>
  );
}

/**
 * The key vault above the key list (`vault`: the ssh.vault value, never null here).
 * File mode: the keys are readable files, with Set up vault (`onSetup`). Vault mode:
 * one quiet line, the advice to switch the own SSH agent off while `ownAgent` is on,
 * and a warning per problem the value reports.
 */
export default function SshVaultNotice({ vault, ownAgent, onSetup }) {
  const copy = sshCopy.vault;
  if (vault.mode !== "vault")
    return (
      <section className="ssh-vault-notice" aria-label={copy.title}>
        <p>{copy.fileNotice}</p>
        <button type="button" className="button secondary compact" onClick={onSetup}>
          {copy.setUp}
        </button>
      </section>
    );
  const warnings = [
    vault.reachable === false && <p key="reachable">{copy.unreachable}</p>,
    vault.updateNeeded && (
      <div key="update">
        <p>{copy.updateNeeded}</p>
        <SetupCommand command={vault.setupCommand} />
      </div>
    ),
    vault.passwordlessSudo && <p key="sudo">{copy.passwordlessSudo}</p>,
    vault.keysNeedingAttention > 0 && (
      <p key="attention">{copy.keysNeedingAttention(vault.keysNeedingAttention)}</p>
    ),
  ].filter(Boolean);
  return (
    <section className="ssh-vault-notice is-vault" aria-label={copy.title}>
      <p>{copy.active}</p>
      {ownAgent && <p>{copy.ownAgentAdvice}</p>}
      {/* Present while empty, so a warning a push brings is announced. */}
      <div className="ssh-vault-warnings" role="status">
        {warnings}
      </div>
    </section>
  );
}
