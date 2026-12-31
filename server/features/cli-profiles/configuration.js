import fs from "node:fs";
import path from "node:path";
import { stringify as toml } from "smol-toml";
import { applyEdits, modify } from "jsonc-parser";
import { parseForESLint } from "toml-eslint-parser";
import { readConfig, atomicText } from "../extensions/mcp-config.js";
import { cliDriver } from "../clis/drivers.js";
import { cliDefinition } from "../clis/catalog.js";
import { mergeMcpSections } from "../extensions/mcp-section.js";

export function profileLocation(accounts, id) {
  const account = accounts.get(id),
    env = accounts.environment(id);
  const boundary = account.kind === "managed" ? accounts.profile(id) : accounts.home;
  const root = cliDriver(account.tool).configRoot(
    { ...env, HOME: accounts.home },
    accounts.home,
  );
  return { account, root, boundary, env };
}
export function documents(location) {
  const { account, root, env } = location;
  return cliDriver(account.tool).profileFiles.sharedDocuments(root, env);
}
export function readShared(location) {
  const output = {};
  for (const doc of documents(location)) {
    const config = readConfig(doc.file, location.boundary, location.account.tool);
    for (const key of doc.keys)
      if (config.data[key] !== undefined) {
        const name = path.basename(doc.file).startsWith("tui.") ? `tui:${key}` : key;
        const value =
          location.account.tool === "codex" && key === "plugins"
            ? scopedCodexPlugins(config.data[key], false)
            : config.data[key];
        const usable = repaired(
          { [name]: value },
          { [name]: output[name] },
          location.account.tool,
        );
        output[name] = merge(usable[name], output[name]);
      }
  }
  return output;
}
export const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
/**
 * The shared `values` with everything of a wrong type (`null`, a text where a map
 * belongs, a server that is no object) replaced by what `other` has there, when that is
 * usable. Merged or synchronized as it is, a slip in one file would delete the valid
 * entries of another.
 */
export function repaired(values, other, tool) {
  const { sharedLists, sharedObjects } = cliDriver(tool).profileFiles;
  const mend = (map, valid, objects) => {
    if (!isRecord(valid)) return map;
    if (!isRecord(map)) return valid;
    return Object.fromEntries(
      Object.entries(map).map(([name, entry]) => {
        const usable = objects(name) ? isRecord(entry) : entry !== null;
        const kept = valid[name];
        const better = objects(name) ? isRecord(kept) : (kept ?? null) !== null;
        return [name, !usable && better ? kept : entry];
      }),
    );
  };
  return Object.fromEntries(
    Object.entries(values).map(([field, value]) => {
      const valid = other[field];
      if (sharedLists.includes(field.replace(/^tui:/, "")))
        return [field, !Array.isArray(value) && Array.isArray(valid) ? valid : value];
      const objects = sharedObjects.includes(field);
      const nested = field === "mcp" && isRecord(value) && isRecord(value.servers);
      const section = mend(value, valid, (name) =>
        field === "mcp" ? name !== "timeout" : objects,
      );
      if (!nested || !isRecord(valid) || !isRecord(valid.servers))
        return [field, section];
      const servers = mend(value.servers, valid.servers, () => true);
      return [field, { ...section, servers }];
    }),
  );
}
// Curated remote installation state belongs to the authenticated profile, even
// though Codex's downloaded plugin cache and local plugin settings are shared.
function scopedCodexPlugins(value, remote) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return remote ? undefined : value;
  return Object.fromEntries(
    Object.entries(value).filter(
      ([id]) => id.endsWith("@openai-curated-remote") === remote,
    ),
  );
}
// The primary definition wins on conflicts; absent entries are retained from the fallback.
export function merge(primary, fallback) {
  if (primary === undefined) return fallback;
  if (Array.isArray(primary) && Array.isArray(fallback))
    return [
      ...new Map(
        [...primary, ...fallback].map((item) => [JSON.stringify(item), item]),
      ).values(),
    ];
  if (
    primary &&
    fallback &&
    typeof primary === "object" &&
    typeof fallback === "object" &&
    !Array.isArray(primary) &&
    !Array.isArray(fallback)
  ) {
    const result = { ...fallback };
    for (const [key, value] of Object.entries(primary))
      result[key] = merge(value, fallback[key]);
    return result;
  }
  return primary;
}
export function writeFields(file, boundary, tool, additions) {
  const before = readConfig(file, boundary, tool);
  if (
    Object.entries(additions).every(
      ([key, value]) => JSON.stringify(before.data[key]) === JSON.stringify(value),
    )
  )
    return;
  let next = before.text || "{}\n";
  if (cliDefinition(tool).configFormat === "toml") {
    next = before.text;
    const nodes = parseForESLint(next).ast.body[0].body;
    const ranges = nodes
      .filter((node) =>
        Object.hasOwn(
          additions,
          node.resolvedKey?.[0] ??
            node.key?.keys?.[0]?.name ??
            node.key?.keys?.[0]?.value,
        ),
      )
      .map((node) => node.range)
      .sort((a, b) => b[0] - a[0]);
    for (const [start, end] of ranges) next = next.slice(0, start) + next.slice(end);
    const fields = Object.fromEntries(
      Object.entries(additions).filter(([, value]) => value !== undefined),
    );
    // A plain value (a section of the wrong type) after a table would belong to it.
    const isTable = ([key, value]) => toml({ [key]: value }).startsWith("[");
    const split = Object.entries(fields);
    const plain = split.filter((item) => !isTable(item));
    const tables = Object.fromEntries(split.filter(isTable));
    next = `${next.trimEnd()}\n\n${toml(tables)}`;
    if (plain.length) next = toml(Object.fromEntries(plain)) + next;
  } else
    for (const [key, value] of Object.entries(additions))
      next = applyEdits(
        next,
        modify(next, [key], value, {
          formattingOptions: { insertSpaces: true, tabSize: 2 },
        }),
      );
  atomicText(file, boundary, before.text, next);
}
export function applyShared(location, values) {
  const docs = documents(location);
  for (const doc of docs) {
    if (!doc.createIfMissing && !fs.existsSync(doc.file)) continue;
    const additions = Object.fromEntries(
      doc.keys.map((key) => [
        key,
        values[path.basename(doc.file).startsWith("tui.") ? `tui:${key}` : key],
      ]),
    );
    if (location.account.tool === "codex") {
      const current = readConfig(doc.file, location.boundary, "codex").data.plugins;
      const ownRemote = scopedCodexPlugins(current, true);
      const shared = scopedCodexPlugins(additions.plugins, false);
      additions.plugins =
        ownRemote && Object.keys(ownRemote).length
          ? { ...(isRecord(shared) && shared), ...ownRemote }
          : shared;
    }
    if (
      !fs.existsSync(doc.file) &&
      Object.values(additions).every((value) => value === undefined)
    )
      continue;
    writeFields(doc.file, location.boundary, location.account.tool, additions);
  }
}

export function mergeShared(primary, fallback) {
  const result = { ...fallback };
  for (const [key, value] of Object.entries(primary)) {
    // `null` in one file must not take away what another one holds.
    if (value === null && fallback[key] !== undefined) continue;
    if (key === "mcp" && value && typeof value === "object") {
      result[key] = mergeMcpSections(value, fallback[key]);
      continue;
    }
    result[key] = Array.isArray(value)
      ? merge(value, fallback[key])
      : value && typeof value === "object"
        ? { ...fallback[key], ...value }
        : value;
  }
  return result;
}
