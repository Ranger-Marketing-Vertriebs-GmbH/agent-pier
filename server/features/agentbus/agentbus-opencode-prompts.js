import { createHash } from "node:crypto";
import { hostRegistered } from "./agentbus-host-registration.js";
import { trustedPeers } from "./agentbus-runtime.js";
import { toolReplies } from "./agentbus-tool-text.js";

// Ends after the launch's own limit for the call (requests/opencode-events.js).
const TIMEOUT_MS = 10000;
/**
 * The id of the `kind` of prompt ("wake" or "hint") about message `id`: OpenCode takes
 * one with a known id once, so one that is sent again never shows twice. The kinds never
 * share an id: a wake with the id of a hint that still waits would start no turn.
 */
const promptId = (kind, id) =>
  `msg_${createHash("sha256").update(`${kind}:${id}`).digest("hex").slice(0, 26)}`;

const failure = (code) => Object.assign(Error("AgentBus notice failed."), { code });

/**
 * The AgentBus notices of OpenCode sessions: prompts for the session's own server, sent
 * through the launch that owns it (`bus.commands`, requests/native-commands.js). A
 * running turn is never interrupted; the prompt waits for its end.
 */
export class AgentBusOpenCodePrompts {
  constructor(broker) {
    this.broker = broker;
  }
  /**
   * Resolves whether OpenCode took the prompt; false without the launch's channel, and
   * the launch refuses it once the terminal shows another conversation.
   */
  async send({ agentpierSessionId, nativeSessionId }, prompt) {
    const sent = await this.broker.bus.commands?.send(
      agentpierSessionId,
      {
        name: "session.prompt",
        params: { sessionID: nativeSessionId, delivery: "queue", ...prompt },
      },
      { timeoutMs: TIMEOUT_MS },
    );
    return sent?.ok === true;
  }
  /** Starts a turn about `message`, now or after the running one. */
  wake(peer, message, text) {
    return this.send(peer, { id: promptId("wake", message.id), text });
  }
  /** Follows `serverUp` in the background; a failure leaves one line without contents. */
  serverAnswered(sessionId) {
    this.serverUp(sessionId).catch((error) =>
      this.broker.log(
        `AgentBus: OpenCode session ${sessionId} did not join or take its unread notice (${error?.code || error?.name || "error"}).`,
      ),
    );
  }
  /**
   * The OpenCode server of a session answers (a launch, a reload, a reconnect): the
   * session joins the bus, and with unread messages its next turn carries their notice;
   * no turn starts for it. Its id follows the oldest unread message, so a further
   * reconnect does not repeat it.
   */
  async serverUp(sessionId) {
    const { access, bus, hostRegistration } = this.broker;
    const session = await bus.sessions.get(sessionId);
    if (
      !hostRegistered(session.tool) ||
      !session.agentbus?.enabled ||
      session.status !== "running"
    )
      return;
    await hostRegistration.join(session);
    const { h, record } = access.record(sessionId);
    const peer = trustedPeers(h).find(
      (item) =>
        item.alive &&
        item.agentpierSessionId === sessionId &&
        item.brokerGeneration === record.generation,
    );
    if (!peer) throw failure("NOT_REGISTERED");
    const unread = bus.queue(h).rows({ recipient: peer.key, status: "pending" });
    if (!unread.length) return;
    const taken = await this.send(peer, {
      id: promptId("hint", unread.at(-1).id),
      text: toolReplies.unread(unread.length),
      resume: false,
    });
    if (!taken) throw failure("PROMPT_REFUSED");
  }
}
