// The client library agentpier-mod.mjs is copied next to this file by the test.
// Records the value it was asked about and answers with a new preview only.
import fs from "node:fs";
import path from "node:path";
import { connect } from "./agentpier-mod.mjs";

connect({
  hooks: {
    "notification.beforeSend": async (value, context) => {
      fs.mkdirSync(process.env.AGENTPIER_MOD_STORAGE, { recursive: true });
      fs.appendFileSync(
        path.join(process.env.AGENTPIER_MOD_STORAGE, "seen.jsonl"),
        `${JSON.stringify({ kind: "filter", value, session: context.session })}\n`,
      );
      return { preview: `${value.preview} (${process.env.AGENTPIER_MOD_ID})` };
    },
  },
});
