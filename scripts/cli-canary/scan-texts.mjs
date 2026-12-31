// Whether the texts AgentPier waits for on a CLI's screen are still in its binary.
import fs from "node:fs";

export const READ_BYTES = 4 * 1024 * 1024;

/**
 * The `texts` found in none of `executableFiles`, neither as UTF-8 nor as UTF-16LE
 * (Bun binaries hold strings either way). Reads in pieces: the binaries have
 * hundreds of megabytes.
 */
export function missingTexts(executableFiles, texts) {
  let missing = texts.map((text) => ({
    text,
    forms: ["utf8", "utf16le"].map((encoding) => Buffer.from(text, encoding)),
  }));
  // What a piece keeps of the previous one, so a text across the edge is found.
  const overlap =
    Math.max(1, ...missing.flatMap((m) => m.forms.map((f) => f.length))) - 1;
  const buffer = Buffer.alloc(overlap + READ_BYTES);
  for (const file of executableFiles) {
    const handle = fs.openSync(file, "r");
    try {
      let kept = 0;
      let read;
      while (missing.length && (read = fs.readSync(handle, buffer, kept, READ_BYTES))) {
        const piece = buffer.subarray(0, kept + read);
        missing = missing.filter(({ forms }) => !forms.some((f) => piece.includes(f)));
        kept = Math.min(overlap, piece.length);
        piece.copy(buffer, 0, piece.length - kept);
      }
    } finally {
      fs.closeSync(handle);
    }
  }
  return missing.map(({ text }) => text);
}
