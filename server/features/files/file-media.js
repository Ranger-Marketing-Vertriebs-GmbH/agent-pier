import path from "node:path";
import { audioType } from "../assistants/agent-audio-types.js";
import { videoType } from "../assistants/agent-video-types.js";

// The first bytes a media container is recognised from: an MP4 ftyp box with its
// brands, two MPEG audio frames, or the EBML header.
export const MEDIA_HEAD_BYTES = 4096;

// The audio and video files the explorer plays inline, by extension: their kind,
// the Content-Type they are served with, and the containers they may hold. The
// container is checked from the first bytes, so a renamed file stays a download.
const media = {
  ".mp3": ["audio", "audio/mpeg", ["mpeg"]],
  ".m4a": ["audio", "audio/mp4", ["isobmff"]],
  ".aac": ["audio", "audio/aac", ["adts", "isobmff"]],
  ".wav": ["audio", "audio/wav", ["wave"]],
  ".ogg": ["audio", "audio/ogg", ["ogg"]],
  ".oga": ["audio", "audio/ogg", ["ogg"]],
  ".opus": ["audio", "audio/ogg", ["ogg"]],
  ".flac": ["audio", "audio/flac", ["flac"]],
  ".weba": ["audio", "audio/webm", ["ebml"]],
  ".mp4": ["video", "video/mp4", ["isobmff"]],
  ".m4v": ["video", "video/mp4", ["isobmff"]],
  ".mov": ["video", "video/quicktime", ["isobmff"]],
  ".webm": ["video", "video/webm", ["ebml"]],
  ".ogv": ["video", "video/ogg", ["ogg"]],
  ".mkv": ["video", "video/x-matroska", ["ebml"]],
  ".avi": ["video", "video/x-msvideo", ["avi"]],
};

/** Whether a file name has an extension the explorer may play. */
export const isMediaName = (name) =>
  Object.hasOwn(media, path.extname(String(name)).toLowerCase());

/** The container family of a file's first bytes, or null. */
export function mediaContainer(head) {
  if (!Buffer.isBuffer(head) || head.length < 4) return null;
  const tag = head.toString("latin1", 0, 4);
  if (head.length >= 12 && head.toString("latin1", 4, 8) === "ftyp")
    // HEIF stills and unknown brands are no media.
    return videoType(head) || audioType(head) ? "isobmff" : null;
  if (tag === "OggS") return "ogg";
  if (tag === "fLaC") return "flac";
  if (tag === "RIFF" && head.length >= 12) {
    const form = head.toString("latin1", 8, 12);
    return form === "WAVE" ? "wave" : form === "AVI " ? "avi" : null;
  }
  if (head.readUInt32BE(0) === 0x1a45dfa3) return "ebml";
  if (audioType(head) === "audio/mpeg") return "mpeg";
  // An ADTS AAC frame header: sync word, layer 0, a valid sampling index.
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0 && ((head[2] >> 2) & 0xf) < 13)
    return "adts";
  return null;
}

/**
 * The kind (`audio` or `video`) and Content-Type of a file the explorer plays
 * inline, from its name and its first bytes; null for every other file.
 */
export function mediaType(name, head) {
  const entry = media[path.extname(String(name)).toLowerCase()];
  if (!entry) return null;
  const [kind, type, containers] = entry;
  const container = mediaContainer(head);
  if (!containers.includes(container)) return null;
  // An .aac file that holds MP4 is AAC in MP4.
  return { kind, type: container === "isobmff" && kind === "audio" ? "audio/mp4" : type };
}
