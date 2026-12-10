// Bounded line reader of the vault's mail relay: splits the bytes a mail server sends
// before the sign-in is done into lines ended by `\r\n` or `\n`. `push()` scans each
// chunk once: a line longer than `maxLineBytes`, or more than `maxLineBytes` bytes
// without a line end, drops it and everything after it, and `next()` throws
// `LINE_TOO_LONG` once the complete lines before it are read. No line beyond the limit
// is ever held, whether or not the caller reads between pushes. No socket, timer or log.

export class LineReader {
  #buffer = Buffer.alloc(0);
  #maxLineBytes;
  // The bytes after the last line end in the buffer.
  #tail = 0;
  #tooLong = false;

  constructor({ maxLineBytes = 8192 } = {}) {
    this.#maxLineBytes = maxLineBytes;
  }

  push(chunk) {
    if (this.#tooLong) return;
    let start = 0;
    for (let end = chunk.indexOf(0x0a); end !== -1; end = chunk.indexOf(0x0a, start)) {
      const before = end > start ? chunk[end - 1] : this.#tail ? this.#buffer.at(-1) : 0;
      const length = this.#tail + end - start - (before === 0x0d ? 1 : 0);
      if (length > this.#maxLineBytes) return this.#refuse(chunk, start);
      this.#tail = 0;
      start = end + 1;
    }
    if (this.#tail + chunk.length - start > this.#maxLineBytes) {
      return this.#refuse(chunk, start);
    }
    this.#tail += chunk.length - start;
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
  }

  /** The next line without its line end, or null while none is complete. */
  next() {
    if (this.#buffer.length === this.#tail) {
      if (this.#tooLong) throw tooLong();
      return null;
    }
    const end = this.#buffer.indexOf(0x0a);
    const stop = end > 0 && this.#buffer[end - 1] === 0x0d ? end - 1 : end;
    const line = this.#buffer.subarray(0, stop);
    this.#buffer = this.#buffer.subarray(end + 1);
    return line;
  }

  /** The unread bytes; empties the reader. */
  rest() {
    const rest = this.#buffer;
    this.#buffer = Buffer.alloc(0);
    this.#tail = 0;
    return rest;
  }

  get pending() {
    return this.#buffer.length;
  }

  // Keeps the complete lines before the line that starts at `start` of `chunk` (or in
  // the buffer's tail when that line began there) and drops the rest.
  #refuse(chunk, start) {
    const keep = this.#buffer.length + start - this.#tail;
    this.#buffer = Buffer.concat([this.#buffer, chunk.subarray(0, start)]).subarray(
      0,
      keep,
    );
    this.#tail = 0;
    this.#tooLong = true;
  }
}

function tooLong() {
  return Object.assign(new Error("Mail line too long"), { code: "LINE_TOO_LONG" });
}
