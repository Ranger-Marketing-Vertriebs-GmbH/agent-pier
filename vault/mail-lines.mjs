// Bounded line reader of the vault's mail relay: splits the bytes a mail server sends
// before the sign-in is done into lines ended by `\r\n` or `\n`. A line that grows past
// `maxLineBytes` without an end is refused, so the reader never holds more than one
// chunk beyond the limit. No socket, timer or log.

export class LineReader {
  #buffer = Buffer.alloc(0);
  #maxLineBytes;

  constructor({ maxLineBytes = 8192 } = {}) {
    this.#maxLineBytes = maxLineBytes;
  }

  push(chunk) {
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
  }

  /** The next line without its line end, or null while none is complete. */
  next() {
    const end = this.#buffer.indexOf(0x0a);
    if (end === -1) {
      if (this.#buffer.length > this.#maxLineBytes) throw tooLong();
      return null;
    }
    const stop = end > 0 && this.#buffer[end - 1] === 0x0d ? end - 1 : end;
    if (stop > this.#maxLineBytes) throw tooLong();
    const line = this.#buffer.subarray(0, stop);
    this.#buffer = this.#buffer.subarray(end + 1);
    return line;
  }

  /** The unread bytes; empties the reader. */
  rest() {
    const rest = this.#buffer;
    this.#buffer = Buffer.alloc(0);
    return rest;
  }

  get pending() {
    return this.#buffer.length;
  }
}

function tooLong() {
  return Object.assign(new Error("Mail line too long"), { code: "LINE_TOO_LONG" });
}
