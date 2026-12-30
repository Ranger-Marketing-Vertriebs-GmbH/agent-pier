import { HELD_KINDS } from "../cli-profiles/held-entries.js";
import { SCAN_RULES, SCAN_VERDICTS } from "../extensions/skill-scan.js";

/**
 * A skill import names the scan verdict, how it arrived and the rules that found
 * something (skill-scan.js); an entry of a sandboxed account the owner took over or
 * discarded its kind (held-extensions.js). Never a name, path, excerpt or file content.
 */
export function extensionAuditDetails(details, event) {
  if (SCAN_VERDICTS.includes(details.verdict)) event.details.verdict = details.verdict;
  if (["zip", "skill-md", "github"].includes(details.importKind))
    event.details.importKind = details.importKind;
  if (Array.isArray(details.scanRules))
    event.details.scanRules = SCAN_RULES.filter((rule) =>
      details.scanRules.includes(rule),
    );
  // A catalog update that needed the override of a blocking rule.
  if (details.overridden === true) event.details.overridden = true;
  if (HELD_KINDS.includes(details.extension)) event.details.extension = details.extension;
}
