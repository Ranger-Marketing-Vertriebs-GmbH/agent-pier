import React, { useEffect, useRef, useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import { filesCopy as copy } from "../../lib/i18n/messages/files.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { mediaFailure } from "./file-media-failure.js";

/**
 * An audio or video file plays inline with the browser's own controls, as in an
 * agent chat (AgentMessageAttachments.jsx): from the inline download route, a byte
 * range at a time. A format this browser cannot play (MKV or AVI in Safari, for
 * example) shows a note instead; a file that failed to load offers a retry. The
 * download stays below either.
 */
export default function FileMediaPreview({ path, kind, src }) {
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState(null);
  // Only the answer for the player still shown counts.
  const current = useRef(attempt);
  current.current = attempt;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const name = path.split("/").at(-1);
  const failed = async (event) => {
    const tried = attempt;
    const reason = await mediaFailure(event.currentTarget.error, src);
    if (mounted.current && current.current === tried) setFailure(reason);
  };
  const retry = () => {
    setFailure(null);
    setAttempt((value) => value + 1);
  };
  return (
    <div className={`file-preview file-media-preview ${kind}`} aria-label={copy.preview}>
      <div className="file-preview-heading">
        <code>{path}</code>
      </div>
      {failure === "unsupported" ? (
        <p className="file-media-unsupported" role="status">
          {copy.mediaUnsupported}
        </p>
      ) : failure === "load" ? (
        <div className="file-media-failed">
          <ErrorMessage error={copy.mediaLoadFailed} />
          <button type="button" className="button secondary compact" onClick={retry}>
            {commonCopy.retry}
          </button>
        </div>
      ) : kind === "video" ? (
        // The media fragment makes Safari, which preloads no frame, show the first.
        <video
          key={attempt}
          controls
          playsInline
          preload="metadata"
          src={`${src}#t=0.001`}
          aria-label={copy.playVideo(name)}
          onError={failed}
        />
      ) : (
        <audio
          key={attempt}
          controls
          preload="metadata"
          src={src}
          aria-label={copy.playAudio(name)}
          onError={failed}
        />
      )}
    </div>
  );
}
