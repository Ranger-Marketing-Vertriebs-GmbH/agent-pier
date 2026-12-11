import React, { useId } from "react";
import Icon from "../../components/Icon.jsx";
import StorageMark from "../../components/StorageMark.jsx";
import { sshKeyStorage } from "../connections/storage-marks.js";
import { sshCopy as copy } from "../../lib/i18n/messages/ssh.js";
import { sshProjectCopy as projectCopy } from "../../lib/i18n/messages/ssh-projects.js";

export default function SshResourceList({
  items,
  tab,
  selectedId,
  select,
  ownerName,
  accesses,
  rowRefs,
  vaultMode = false,
}) {
  const idPrefix = useId();
  const isAccess = tab === "accesses";
  return (
    <div className="ssh-resource-list">
      <div className="ssh-list-columns" aria-hidden="true">
        <span>{isAccess ? copy.nameConnection : copy.name}</span>
        <span>{projectCopy.project}</span>
        <span>{isAccess ? copy.signIn : copy.keyInUse}</span>
      </div>
      <ul aria-label={isAccess ? copy.accessesTab : copy.keysTab}>
        {items.map((item) => {
          const storage = isAccess ? null : sshKeyStorage(item, vaultMode);
          return (
            <li key={item.id}>
              <button
                ref={(node) => {
                  if (node) rowRefs.current.set(item.id, node);
                  else rowRefs.current.delete(item.id);
                }}
                className={`ssh-resource-row${selectedId === item.id ? " selected" : ""}`}
                aria-label={item.name}
                aria-describedby={`${isAccess ? `${idPrefix}-${item.id}-endpoint ` : ""}${storage ? `${idPrefix}-${item.id}-storage ` : ""}${idPrefix}-${item.id}-owner ${idPrefix}-${item.id}-meta`}
                aria-expanded={selectedId === item.id}
                aria-controls={selectedId === item.id ? "ssh-details" : undefined}
                onClick={() => select(item.id)}
              >
                <span className="ssh-resource-name">
                  <Icon name={isAccess ? "terminal" : "shield"} />
                  <span>
                    <strong>
                      {item.name}
                      {isAccess && item.type === "sftp" && (
                        <span className="badge ssh-type-badge">{copy.sftpBadge}</span>
                      )}
                      {storage && (
                        <StorageMark {...storage} id={`${idPrefix}-${item.id}-storage`} />
                      )}
                      {/* A key the vault could not take is findable in the list. */}
                      {!isAccess && item.needsAttention && (
                        <span className="badge ssh-type-badge ssh-badge-warning">
                          {copy.vault.needsAttention}
                        </span>
                      )}
                    </strong>
                    {isAccess && (
                      <small id={`${idPrefix}-${item.id}-endpoint`}>
                        {item.username}@{item.host}
                        {item.port !== 22 ? `:${item.port}` : ""}
                        {item.remoteRoot ? ` · ${item.remoteRoot}` : ""}
                      </small>
                    )}
                  </span>
                </span>
                <span className="ssh-resource-owner" id={`${idPrefix}-${item.id}-owner`}>
                  <span className="ssh-owner-badge">{ownerName(item)}</span>
                </span>
                <span className="ssh-resource-meta" id={`${idPrefix}-${item.id}-meta`}>
                  {isAccess
                    ? item.auth === "password"
                      ? copy.signInPassword
                      : item.keyMissing
                        ? copy.keyDeleted
                        : item.keyName
                    : accesses === null
                      ? copy.usageUnavailable
                      : copy.accessCount(
                          accesses.filter((access) => access.keyId === item.id).length,
                        )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
