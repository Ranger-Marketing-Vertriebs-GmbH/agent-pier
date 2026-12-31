// The one rule for a shared section of the wrong type (`null`, or a text or list where a
// map belongs): it is never synchronized. It neither says that its entries were removed
// nor is it an entry itself, so wherever `repaired` finds no usable value for it, both
// profiles keep what they have there and the next account may repair it.
import { cliDriver } from "../clis/drivers.js";
import { isOldServer, nestedServers } from "../extensions/mcp-section.js";
import { isRecord } from "./configuration.js";

// A section is named by its path: `[field]`, or `["mcp", "servers"]` for the server map
// OpenCode 2 has inside `mcp`.
const at = (values, [field, name]) =>
  name === undefined
    ? values[field]
    : isRecord(values[field])
      ? values[field][name]
      : undefined;
const covers = (paths, [field, name]) =>
  paths.some(([f, n]) => f === field && (n === undefined || n === name));
/** Whether one of `paths` is `path`, lies below it or above it. */
export const sameField = (paths, [field]) => paths.some(([f]) => f === field);

/** The paths of the sections of the wrong type in the shared `values` of `tool`. */
export function unusableSections(values, tool) {
  const { sharedLists } = cliDriver(tool).profileFiles;
  return Object.entries(values).flatMap(([field, value]) => {
    const list = sharedLists.includes(field.replace(/^tui:/, ""));
    if (!(list ? Array.isArray(value) : isRecord(value))) return [[field]];
    const { servers } = value;
    return field === "mcp" && servers !== undefined && !isRecord(servers)
      ? [[field, "servers"]]
      : [];
  });
}

/** `values` with each section of `paths` as `from` has it, or without it. */
export function withSections(values, paths, from = {}) {
  const result = { ...values };
  for (const path of paths) {
    const [field, name] = path;
    const value = at(from, path);
    if (name === undefined) {
      if (value === undefined) delete result[field];
      else result[field] = value;
    } else if (value !== undefined) result[field] = { ...result[field], [name]: value };
    else if (isRecord(result[field])) {
      result[field] = { ...result[field] };
      delete result[field][name];
    }
  }
  return result;
}

/** `baseline` (synchronization.js) without, or with only, the entries of `paths`. */
const split = (baseline, paths, inside) =>
  Object.fromEntries(
    Object.entries(baseline).filter(([key]) => covers(paths, JSON.parse(key)) === inside),
  );
export const baselineOutside = (baseline, paths) => split(baseline, paths, false);
export const baselineOf = (baseline = {}, paths) => split(baseline, paths, true);

/** Whether a well-formed section holds no entry; in `mcp`, a timeout is none. */
const isEmpty = (section, [field, name]) =>
  field === "mcp" && name === undefined
    ? !Object.keys(section).some((key) => isOldServer(section, key)) &&
      isEmpty(nestedServers(section, "servers"), [field, "servers"])
    : !Object.keys(section).length;

/**
 * What an account can do for the unusable sections of the shared profile (`broken`),
 * `usable` being its values without its own unusable ones and without AgentPier's
 * entries: `none` lists those it has no entry for, `empty` those of them it has as a
 * well-formed section without entries, the last choice when no account has any. One the
 * account has only in part, because `malformed` names a section of its own there, never
 * stands in: what is missing would count as removed.
 */
export function withoutEntries(broken, usable, malformed = []) {
  const partial = (path) => sameField(malformed, path);
  const none = broken.filter((path) => {
    const section = at(usable, path);
    return section === undefined || partial(path) || isEmpty(section, path);
  });
  const empty = none.filter((path) => !partial(path) && at(usable, path) !== undefined);
  return { none, empty };
}
