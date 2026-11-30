/*
 * A reader for XML property lists as `plutil -convert xml1` prints them, for the
 * plists plutil cannot turn into JSON (simctl's `listapps` holds data values), and
 * a writer for the few shapes usbmuxd's requests need (usbmux.js).
 * dict, array, string, integer, real, true, false, date (kept as its text) and data
 * (kept as base64). Anything else throws "not a plist". The input is plutil's own
 * output on the bridge, so this is no general XML parser: no attributes on value
 * elements, no CDATA, no comments inside the plist.
 */
const TOKEN = /<(\/?)([a-z]+)(\s*\/)?>|([^<]+)/g;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const MAX_DEPTH = 32;

const invalid = () => new Error("not a plist");
const decode = (text) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex
      ? String.fromCodePoint(Number.parseInt(hex, 16))
      : dec
        ? String.fromCodePoint(Number(dec))
        : (ENTITIES[name] ?? all),
  );

export function parseXmlPlist(xml) {
  const start = typeof xml === "string" ? xml.indexOf("<plist") : -1;
  const end = start >= 0 ? xml.indexOf(">", start) : -1;
  if (end < 0) throw invalid();
  const tokens = [];
  for (const match of xml.slice(end + 1).matchAll(TOKEN)) {
    if (match[4] !== undefined) {
      if (match[4].trim()) tokens.push({ text: match[4] });
      else tokens.push({ space: match[4] });
    } else tokens.push({ close: match[1] === "/", name: match[2], empty: !!match[3] });
  }
  let at = 0;
  const skipSpace = () => {
    while (tokens[at]?.space !== undefined) at++;
  };
  const expectClose = (name) => {
    skipSpace();
    const token = tokens[at++];
    if (!token?.close || token.name !== name) throw invalid();
  };
  // The text of a simple element, up to its closing tag.
  const textOf = (name) => {
    let text = "";
    while (
      tokens[at] &&
      (tokens[at].text !== undefined || tokens[at].space !== undefined)
    ) {
      const piece = tokens[at++];
      text += piece.text ?? piece.space;
    }
    const token = tokens[at++];
    if (!token?.close || token.name !== name) throw invalid();
    return decode(text);
  };
  const value = (depth) => {
    if (depth > MAX_DEPTH) throw invalid();
    skipSpace();
    const token = tokens[at++];
    if (!token || token.close || token.name === undefined) throw invalid();
    const { name, empty } = token;
    switch (name) {
      case "true":
      case "false":
        if (!empty) expectClose(name);
        return name === "true";
      case "string":
        return empty ? "" : textOf(name);
      case "integer":
      case "real": {
        const number = Number(textOf(name).trim());
        if (!Number.isFinite(number)) throw invalid();
        return number;
      }
      case "date":
        return textOf(name).trim();
      case "data":
        return empty
          ? ""
          : Buffer.from(textOf(name).replace(/\s+/g, ""), "base64").toString("base64");
      case "array": {
        const list = [];
        if (empty) return list;
        for (;;) {
          skipSpace();
          if (tokens[at]?.close && tokens[at].name === "array") {
            at++;
            return list;
          }
          list.push(value(depth + 1));
        }
      }
      case "dict": {
        const dict = {};
        if (empty) return dict;
        for (;;) {
          skipSpace();
          const next = tokens[at++];
          if (next?.close && next.name === "dict") return dict;
          if (next?.name !== "key" || next.close || next.empty) throw invalid();
          const key = textOf("key");
          Object.defineProperty(dict, key, {
            value: value(depth + 1),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
      default:
        throw invalid();
    }
  };
  const result = value(0);
  expectClose("plist");
  return result;
}

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const escape = (text) => text.replace(/[&<>]/g, (character) => ESCAPES[character]);

function valueXml(value, depth) {
  if (depth > MAX_DEPTH) throw new TypeError("too deep for a plist");
  if (typeof value === "string") return `<string>${escape(value)}</string>`;
  if (typeof value === "boolean") return value ? "<true/>" : "<false/>";
  if (Number.isSafeInteger(value)) return `<integer>${value}</integer>`;
  if (Array.isArray(value))
    return `<array>${value.map((item) => valueXml(item, depth + 1)).join("")}</array>`;
  if (value && typeof value === "object")
    return `<dict>${Object.entries(value)
      .map(([key, item]) => `<key>${escape(key)}</key>${valueXml(item, depth + 1)}`)
      .join("")}</dict>`;
  throw new TypeError("not a plist value");
}

/**
 * The XML property list of `value`: strings, booleans, safe integers, arrays and
 * dictionaries only (anything else throws a TypeError).
 */
export function writeXmlPlist(value) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${valueXml(value, 0)}</plist>\n`;
}
