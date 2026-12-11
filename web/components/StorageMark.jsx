import React from "react";
import Icon from "./Icon.jsx";
import { storageMarkCopy as copy } from "../lib/i18n/messages/components.js";
import "./storage-mark.css";

/**
 * Where a login's secret is kept, beside its name in a list while a key vault runs:
 * `storage` "vault" is a calm "Key vault" mark with a lock, "file" a "File" mark in
 * the warning colour whose `reason` (a sentence) is its tooltip and is read with it.
 * Any other value (no vault, no secret, a state the caller does not mark) renders
 * nothing. The mark is not dismissible; `id` lets a row name it in aria-describedby.
 */
export default function StorageMark({ storage, reason = "", id }) {
  if (storage === "vault")
    return (
      <span className="storage-mark is-vault" id={id}>
        <Icon name="lock" size={12} />
        {copy.vault}
      </span>
    );
  if (storage !== "file") return null;
  return (
    <span className="storage-mark is-file" id={id} title={reason || undefined}>
      {copy.file}
      {reason && <span className="visually-hidden">{copy.because(reason)}</span>}
    </span>
  );
}
