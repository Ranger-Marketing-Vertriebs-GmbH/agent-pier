// The live `account.opencodeCopies:<id>` topic, owner only like the accounts routes: the
// value GET /api/accounts/:id/opencode-copies answers. Copies are made and deleted by
// AgentPier alone, which announces both (data-copy.js).
import { openCodeCopies } from "../clis/opencode/account-copies.js";
import { onCopiesChanged } from "../clis/opencode/data-copy.js";
import { ACCOUNT_AUTH_PARAM } from "./live-auth-topics.js";

/** The topic definition for LiveHub#define. */
export function openCodeCopiesTopic(services) {
  return {
    name: "account.opencodeCopies",
    mode: "state",
    param: ACCOUNT_AUTH_PARAM,
    authorize: (principal) => principal?.role === "owner",
    scopeKey: () => "owner",
    read: async (_principal, id) => {
      try {
        return openCodeCopies(services.accounts, id);
      } catch (error) {
        // An account removed meanwhile: the route's refusal, not a fault.
        if (error?.status === 404) error.expected = true;
        throw error;
      }
    },
    watch: ({ invalidate }) => onCopiesChanged(invalidate),
  };
}

export const HELD_EXTENSIONS_SAMPLE_MS = 30000;
/**
 * The live `account.heldExtensions:<id>` topic, owner only: what GET
 * /api/accounts/:id/extensions/held answers. AgentPier announces its own writes and
 * launches; a CLI changes its configuration without telling, so the hub also samples
 * the files while a visible tab watches.
 */
export function heldExtensionsTopic(services) {
  const { held } = services.sharedProfiles;
  return {
    name: "account.heldExtensions",
    mode: "state",
    param: ACCOUNT_AUTH_PARAM,
    sampleMs: HELD_EXTENSIONS_SAMPLE_MS,
    authorize: (principal) => principal?.role === "owner",
    scopeKey: () => "owner",
    read: async (_principal, id) => {
      try {
        return held.list(id);
      } catch (error) {
        if (error?.status === 404) error.expected = true;
        throw error;
      }
    },
    watch: ({ invalidate }) => held.onChange(invalidate),
  };
}
