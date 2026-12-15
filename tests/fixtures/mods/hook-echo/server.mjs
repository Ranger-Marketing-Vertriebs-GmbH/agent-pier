// The client library agentpier-mod.mjs is copied next to this file by the test.
import fs from "node:fs";
import path from "node:path";
import { connect } from "./agentpier-mod.mjs";

const record = (kind, body) => {
  fs.mkdirSync(process.env.AGENTPIER_MOD_STORAGE, { recursive: true });
  fs.appendFileSync(
    path.join(process.env.AGENTPIER_MOD_STORAGE, "seen.jsonl"),
    `${JSON.stringify({ kind, ...body })}\n`,
  );
};

connect({
  hooks: {
    "session.turnFinished": async (payload, context) => {
      record("event", { payload, session: context.session, version: context.version });
    },
    "notification.beforeSend": async (value, context) => {
      record("filter", { value, session: context.session });
      return { ...value, title: `${value.title} [${process.env.AGENTPIER_MOD_ID}]` };
    },
  },
});
