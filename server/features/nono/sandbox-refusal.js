import { problem } from "../../lib/storage.js";

export const SANDBOX_REFUSED = "SANDBOX_REFUSED";

/**
 * Why a sandboxed launch, or work in a folder its sessions may write, does not happen.
 * The code tells a reload to show this text instead of its general one.
 */
export const sandboxRefusal = (message, status = 400) =>
  Object.assign(problem(message, status), { code: SANDBOX_REFUSED });
