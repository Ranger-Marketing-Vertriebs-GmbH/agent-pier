// Neither the events nor the filters are ever answered.
import { connect } from "./agentpier-mod.mjs";

const never = () => new Promise(() => {});
connect({
  hooks: { "session.turnFinished": never, "notification.beforeSend": never },
});
