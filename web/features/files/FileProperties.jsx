import React, { useEffect, useRef, useState } from "react";
import FileLink from "../../components/FileLink.jsx";
import FileMediaPreview from "./FileMediaPreview.jsx";
import { FileJobIssue, isFileJobActive } from "./FileJobs.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import { filesCopy as copy } from "../../lib/i18n/messages/files.js";

import Icon from "../../components/Icon.jsx";
import { explorerLayoutCopy as layout } from "../../lib/i18n/messages/explorer-layout.js";
import { writeClipboard } from "../../lib/clipboard.js";
import useNarrow from "../../lib/useNarrow.js";
import { breakpoints, mediaQueries } from "../../lib/breakpoints.js";

function value(value) {
  return value === null || value === undefined || value === "" ? "—" : value;
}

export default function FileProperties({
  actionTarget,
  selectedPath,
  entry,
  links,
  preview,
  error,
  previewError,
  previewOwner,
  loading,
  onClose,
  onOpenLink,
  sizeJob,
  sizePending,
  onSize,
}) {
  const downloadHref = entry?.type === "file" ? links.directDownload(entry.path) : null;
  const openHref = preview?.type === "pdf" ? links.inlineDownload(entry.path) : null;
  const closeRef = useRef(null);
  // Phone layout: the window's width, or the pane's inside a split view.
  const phone = useNarrow(mediaQueries.phone, breakpoints.phone);
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  useEffect(() => {
    if (phoneRef.current) {
      closeRef.current?.focus({ preventScroll: true });
      closeRef.current?.closest(".file-explorer")?.scrollTo({ top: 0 });
    }
  }, [selectedPath]);
  const ownerRef = useRef(null);
  const [copyResult, setCopyResult] = useState(null);
  if (
    !ownerRef.current ||
    ownerRef.current.selection !== previewOwner ||
    ownerRef.current.preview !== preview
  )
    ownerRef.current = { selection: previewOwner, preview };
  const owner = ownerRef.current;
  const copyStatus = copyResult?.owner === owner ? copyResult.status : "";
  const copyAll = async () => {
    if (preview?.type !== "text") return;
    setCopyResult({ owner, status: "copying" });
    const status = (await writeClipboard(preview.text)) ? "copied" : "copyFailed";
    setCopyResult((current) =>
      current?.owner === owner && ownerRef.current === owner
        ? { owner, status }
        : current,
    );
  };

  return (
    <section className="file-properties" aria-label={copy.properties}>
      <header>
        <button
          ref={closeRef}
          type="button"
          className="icon-button file-preview-back"
          aria-label={layout.backToList}
          onClick={onClose}
        >
          <Icon name="back" />
        </button>
        <h2>{entry?.name || selectedPath?.split("/").at(-1) || copy.properties}</h2>
        <button
          type="button"
          className="icon-button file-preview-close"
          aria-label={copy.close}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </header>
      {!entry && !loading && <p>{copy.selectForProperties}</p>}
      {loading && <p role="status">{copy.loadingProperties}</p>}
      <ErrorMessage error={error?.message} />
      {entry && (
        <>
          <ErrorMessage error={previewError?.message} />
          {preview?.type === "text" && (
            <div className="file-preview" aria-label={copy.preview}>
              <div className="file-preview-heading">
                <code>{entry.path}</code>
                <div className="file-preview-actions">
                  <button
                    type="button"
                    className="button secondary compact"
                    disabled={copyStatus === "copying"}
                    onClick={copyAll}
                  >
                    {copy.copyAll}
                  </button>
                </div>
              </div>
              {copyStatus === "copied" && <p role="status">{copy.copied}</p>}
              <ErrorMessage error={copyStatus === "copyFailed" ? copy.copyFailed : ""} />
              <pre>{preview.text}</pre>
            </div>
          )}
          {preview?.type === "image" && (
            <div className="file-preview" aria-label={copy.preview}>
              <div className="file-preview-heading">
                <code>{entry.path}</code>
              </div>
              <img src={preview.source} alt={entry.path} />
            </div>
          )}
          {preview?.type === "media" && (
            <FileMediaPreview
              // A file changed on disk starts over, also after a failed load.
              key={`${entry.path}:${entry.revision}`}
              path={entry.path}
              kind={preview.kind}
              src={links.inlineDownload(entry.path)}
            />
          )}
          <div className="file-preview-primary-actions">
            <div ref={actionTarget} />
            {openHref && (
              <a
                className="button secondary compact"
                href={openHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                {copy.openPdf}
              </a>
            )}
            {downloadHref && (
              <FileLink className="button secondary compact" href={downloadHref}>
                {copy.downloadFile}
              </FileLink>
            )}
          </div>
          <details className="file-details" key={selectedPath}>
            <summary>{layout.details}</summary>
            <dl>
              <dt>{copy.name}</dt>
              <dd>{entry.name}</dd>
              <dt>{copy.path}</dt>
              <dd>{entry.path}</dd>
              <dt>{copy.type}</dt>
              <dd>{copy.types[entry.type]}</dd>
              <dt>{copy.size}</dt>
              <dd>
                {entry.type !== "directory"
                  ? value(entry.size)
                  : sizeJob?.status === "completed" &&
                      !sizeJob.issue &&
                      sizeJob.totalBytes !== null
                    ? copy.measuredSize(sizeJob.totalBytes)
                    : sizeJob && !isFileJobActive(sizeJob)
                      ? copy.partialSize(sizeJob.completedBytes)
                      : sizePending || isFileJobActive(sizeJob)
                        ? copy.sizePending
                        : copy.sizeUnknown}
              </dd>
              <dt>{copy.modified}</dt>
              <dd>{value(entry.modifiedAt)}</dd>
              <dt>{copy.permissions}</dt>
              <dd>{entry.mode.toString(8).slice(-4)}</dd>
              <dt>{copy.linkTarget}</dt>
              <dd>{value(entry.linkTarget)}</dd>
            </dl>
            {entry.type === "directory" && (
              <>
                <button
                  type="button"
                  className="button secondary"
                  disabled={sizePending || isFileJobActive(sizeJob)}
                  onClick={onSize}
                >
                  {copy.calculateSize}
                </button>
                <FileJobIssue issue={sizeJob?.issue} />
              </>
            )}
            {entry.type === "symlink" && (
              <button type="button" className="button secondary" onClick={onOpenLink}>
                {copy.openLink}
              </button>
            )}
          </details>
        </>
      )}
    </section>
  );
}
