import React, { useId, useState } from "react";
import Icon from "../../components/Icon.jsx";
import Modal from "../../components/Modal.jsx";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { sshCopy } from "../../lib/i18n/messages/ssh.js";
import SshCopy from "./SshCopy.jsx";
import useSshVault from "./useSshVault.js";
import "./ssh.css";
import "./vault-status.css";

// The server's reason a token stays a file, as the key of `sshCopy.vault.tokensReason`.
const countOf = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);

const TOKEN_REASONS = {
  "update-needed": "updateNeeded",
  "no-forwarder": "noForwarder",
  "proxy-or-ca": "proxyOrCa",
  "outside-limits": "outsideLimits",
  "update-recovery": "updateRecovery",
  "login-renewal": "loginRenewal",
  "login-own-reason": "loginOwnReason",
};

/** A command of the value, read-only, with its copy action. */
function SetupCommand({ command, label = sshCopy.vault.setupCommand }) {
  return <SshCopy label={label} text={command} button={sshCopy.copyCommand} />;
}

/**
 * The setup command to run again and the hint to reload afterwards: nothing tells the
 * server when the owner ran it. Nothing without a command.
 */
function RunAgain({ command }) {
  if (!command) return null;
  return (
    <>
      <SetupCommand command={command} />
      <p className="field-description">{sshCopy.vault.reloadAfterSetup}</p>
    </>
  );
}

/**
 * Set up vault: the command from the server, what it needs (sudo, a terminal on the
 * computer AgentPier runs on) and what follows (a restart moves the keys; older keys
 * stay marked). `restarts`: the command restarts AgentPier itself
 * (`setupAndRestartCommand`), so the dialog does not ask the owner to.
 */
export function SshVaultSetupDialog({ command, restarts = false, close }) {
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
      <p>{restarts ? copy.setupRestarts : copy.setupRestart}</p>
      <p className="field-description">{copy.setupPreVault}</p>
    </Modal>
  );
}

/**
 * The key vault as one line, under SSH/SFTP accesses › Keys and at the top of
 * Connections (`vault`: the ssh.vault value, never null here). File mode: a short
 * invitation with Set up vault (`onSetup`) and the explanation behind Details. Vault
 * mode: "Key vault active · N logins, N passwords, N keys" with a Details toggle
 * (collapsed, not kept) that holds the explanation, the advice to switch the own SSH
 * agent off while `ownAgent` is on, and the export command. A warning that needs action
 * stays visible under the line until it is fixed: an access key the vault does not
 * know or refuses with the setup command, an unusable key file with its folder, an
 * update, sudo without a password, keys, passwords or tokens left as files with their
 * reason, a vault that does not answer. A missing command leaves out its button or
 * field, never a dead one.
 */
export default function SshVaultNotice({ vault, ownAgent, onSetup }) {
  const copy = sshCopy.vault;
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const toggle = (
    <button
      type="button"
      className="button secondary compact vault-status-toggle"
      aria-expanded={open}
      aria-controls={detailsId}
      onClick={() => setOpen((value) => !value)}
    >
      {copy.details}
      <Icon name="down" size={14} />
    </button>
  );
  if (vault.mode !== "vault")
    return (
      <section className="ssh-vault-notice" aria-label={copy.title}>
        <div className="vault-status-line">
          <p>{copy.fileSummary}</p>
          {vault.setupCommand && (
            <button type="button" className="button secondary compact" onClick={onSetup}>
              {copy.setUp}
            </button>
          )}
          {toggle}
        </div>
        {open && (
          <div className="vault-status-details" id={detailsId}>
            <p>{copy.fileNotice}</p>
          </div>
        )}
      </section>
    );
  const warnings = [
    vault.reachable === false && <p key="reachable">{copy.unreachable}</p>,
    // Protocol 9 holds everything; it only does not check who uses it yet.
    vault.updateNeeded && vault.vaultProtocol === 9 && (
      <div key="update">
        <p>{copy.updateUnchecked}</p>
        <RunAgain command={vault.setupCommand} />
      </div>
    ),
    // The restart moves the remaining files: the command does it where it can.
    vault.updateNeeded && vault.vaultProtocol !== 9 && (
      <div key="update">
        <p>{copy.updateNeeded}</p>
        {vault.setupAndRestartCommand ? (
          <>
            <p>{copy.updateAgainRestarts}</p>
            <SetupCommand command={vault.setupAndRestartCommand} />
          </>
        ) : (
          vault.setupCommand && (
            <>
              <p>{copy.updateAgain}</p>
              <SetupCommand command={vault.setupCommand} />
            </>
          )
        )}
      </div>
    ),
    // The key file first: until it can be used, running install does not help.
    vault.accessKeyUnusable && (
      <div key="access-unusable">
        <p>
          {copy.accessKeyUnusable(
            vault.accessKeyUnusable.folder,
            vault.accessKeyUnusable.reason,
          )}
        </p>
        {/* The update block above already shows the command: once is enough. */}
        {!vault.updateNeeded && <RunAgain command={vault.setupCommand} />}
      </div>
    ),
    // An older vault asks for its update above; install then registers the key too.
    !vault.updateNeeded &&
      !vault.accessKeyUnusable &&
      (vault.accessKeyUnknown || vault.accessKeyRefused) && (
        <div key="access-key">
          <p>{vault.accessKeyUnknown ? copy.accessKeyUnknown : copy.accessKeyRefused}</p>
          <RunAgain command={vault.setupCommand} />
        </div>
      ),
    vault.passwordlessSudo && <p key="sudo">{copy.passwordlessSudo}</p>,
    vault.keysNeedingAttention > 0 && (
      <p key="attention">{copy.keysNeedingAttention(vault.keysNeedingAttention)}</p>
    ),
    // Entering a password again needs the vault: the unreachable line speaks instead.
    vault.reachable !== false && vault.passwordsNeedingAttention > 0 && (
      <p key="passwords">
        {copy.passwordsNeedingAttention(vault.passwordsNeedingAttention)}
      </p>
    ),
    // The vault must answer for a token to be entered again, as for a password.
    vault.reachable !== false && vault.tokensNeedingAttention > 0 && (
      <p key="tokens">{copy.tokensNeedingAttention(vault.tokensNeedingAttention)}</p>
    ),
    vault.tokensLeftAsFiles > 0 && (
      <div key="token-files">
        <p>{copy.tokensLeftAsFiles(vault.tokensLeftAsFiles)}</p>
        {/* The update block above already gives this advice and the command. */}
        {!(vault.updateNeeded && vault.tokensFileReason === "update-needed") && (
          <p>{copy.tokensReason[TOKEN_REASONS[vault.tokensFileReason] ?? "retry"]}</p>
        )}
      </div>
    ),
    // No token left as a file, but those in the vault may fail under a proxy or own CA.
    !(vault.tokensLeftAsFiles > 0) &&
      vault.tokensInVault > 0 &&
      vault.tokensFileReason === "proxy-or-ca" && (
        <p key="token-proxy">{copy.tokensReason.proxyOrCa}</p>
      ),
  ].filter(Boolean);
  const passwords =
    countOf(vault.sftpPasswordsInVault) + countOf(vault.mailPasswordsInVault);
  return (
    <section className="ssh-vault-notice is-vault" aria-label={copy.title}>
      <div className="vault-status-line">
        <Icon name="lock" size={14} />
        <p>
          {copy.summary(
            countOf(vault.tokensInVault),
            passwords,
            countOf(vault.keysInVault),
          )}
        </p>
        {toggle}
      </div>
      {/* Present while empty, so a warning a push brings is announced. */}
      <div className="ssh-vault-warnings" role="status">
        {warnings}
      </div>
      {open && (
        <div className="vault-status-details" id={detailsId}>
          {/* Passwords are in the vault only while it serves their relay. */}
          <p>{vault.passwordsInVault === true ? copy.active : copy.activeKeysOnly}</p>
          {vault.tokensInVault > 0 && <p>{copy.tokensActive(vault.tokensInVault)}</p>}
          {vault.mailPasswordsInVault > 0 && (
            <p>{copy.mailActive(vault.mailPasswordsInVault)}</p>
          )}
          {ownAgent && <p>{copy.ownAgentAdvice}</p>}
          {vault.exportCommand && (
            <section className="vault-status-export" aria-label={copy.exportTitle}>
              <h3>{copy.exportTitle}</h3>
              <p>{copy.exportIntro}</p>
              <SetupCommand command={vault.exportCommand} label={copy.exportCommand} />
            </section>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The key vault line at the top of Connections, for every kind of login: the same line
 * and status source as under SSH/SFTP accesses, with its own setup dialog. Nothing
 * while the ssh.vault value is unknown.
 */
export function ConnectionsVaultLine() {
  const { value } = useSshVault();
  const [setup, setSetup] = useState(false);
  if (!value) return null;
  return (
    <>
      <SshVaultNotice vault={value} onSetup={() => setSetup(true)} />
      {setup && value.setupCommand && (
        <SshVaultSetupDialog
          command={value.setupAndRestartCommand || value.setupCommand}
          restarts={Boolean(value.setupAndRestartCommand)}
          close={() => setSetup(false)}
        />
      )}
    </>
  );
}
