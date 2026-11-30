import React, { useState } from "react";
import { filesCopy as copy } from "../../lib/i18n/messages/files.js";

/**
 * An audio or video file plays inline with the browser's own controls, as in an
 * agent chat (AgentMessageAttachments.jsx): from the inline download route, a byte
 * range at a time. A format this browser cannot play (MKV or AVI in Safari, for
 * example) shows a note instead; the download stays below.
 */
export default function FileMediaPreview({ path, kind, src }) {
  const [failed, setFailed] = useState(false);
  const name = path.split("/").at(-1);
  return (
    <div className={`file-preview file-media-preview ${kind}`} aria-label={copy.preview}>
      <div className="file-preview-heading">
        <code>{path}</code>
      </div>
      {failed ? (
        <p className="file-media-unsupported" role="status">
          {copy.mediaUnsupported}
        </p>
      ) : kind === "video" ? (
        // The media fragment makes Safari, which preloads no frame, show the first.
        <video
          controls
          playsInline
          preload="metadata"
          src={`${src}#t=0.001`}
          aria-label={copy.playVideo(name)}
          onError={() => setFailed(true)}
        />
      ) : (
        <audio
          controls
          preload="metadata"
          src={src}
          aria-label={copy.playAudio(name)}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}
