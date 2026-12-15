// The address of a mod page: /m/<id> and /m/<id>/<page…>. The id follows the stage 1 rule
// (no "--"), the page is "" or up to three segments (see isPagePath).
import { isPagePath } from "./mod-api.js";

const MOD_ID = /^[a-z][a-z0-9-]{1,30}$/;

/** Whether `modId` and `page` form the address of a mod page. */
export const isModPageAddress = (modId, page) =>
  MOD_ID.test(modId) && !modId.includes("--") && isPagePath(page);
