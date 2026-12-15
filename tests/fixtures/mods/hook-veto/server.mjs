import { connect } from "./agentpier-mod.mjs";

connect({ hooks: { "notification.beforeSend": async () => false } });
