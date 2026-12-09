// The service door's lookup (service-door.js `routes.target`): which vault record a
// credential name stands for. `t-<botId>` is an agent's own bot (native-telegram-store.js),
// `deepgram` the Deepgram key (speech-connections.js), `brave` the Brave key
// (web-search-settings.js). Each store's marker names the ref; the record the vault last
// listed must have the store's kind and binding, or the door would send another
// record's secret to that record's own origin.
import { sameBinding } from "../ssh/vault-token-wire.js";
import { BRAVE_SERVICE, DEEPGRAM_SERVICE } from "./service-access.js";

const TELEGRAM = /^t-(\d{1,20})$/;

export class ServiceKeys {
  #listing = null;

  /**
   * `tokens` the token backend; `bots`, `speech` and `webSearch` functions answering
   * the live NativeTelegramStore, SpeechConnections and WebSearchSettings, or null
   * (the agent feature switched off).
   */
  constructor({ tokens, bots, speech, webSearch }) {
    Object.assign(this, { tokens, bots, speech, webSearch });
  }

  // `{ ref, binding }` of the credential `name` (ref null without a marker), or null
  // when no store has such a credential.
  #marker(name) {
    const bot = TELEGRAM.exec(name);
    if (bot) {
      const store = this.bots();
      const ref = store?.botMarker(bot[1]);
      return ref === undefined ? null : { ref, binding: store.binding() };
    }
    if (name === DEEPGRAM_SERVICE) {
      const store = this.speech();
      return store ? { ref: store.marker(), binding: store.deepgramBinding() } : null;
    }
    if (name === BRAVE_SERVICE) {
      const store = this.webSearch();
      return store ? { ref: store.braveMarker(), binding: store.braveBinding() } : null;
    }
    return null;
  }

  /**
   * `{ ref, origin }` of the credential `name`; "missing" without a marker, for a ref
   * the vault does not hold or a record of another kind or binding; "no-vault" when the
   * vault has not listed its records and does not answer; null outside vault mode or
   * for a name no store has.
   */
  async target(name) {
    if (this.tokens?.mode !== "vault") return null;
    const found = this.#marker(String(name));
    if (!found) return null;
    const { ref, binding } = found;
    if (!ref) return "missing";
    // Not listed yet (the vault did not answer at the start): ask it once for all lookups.
    if (this.tokens.holds(ref) === null)
      await (this.#listing ??= Promise.resolve()
        .then(() => this.tokens.list())
        .catch(() => {})
        .finally(() => (this.#listing = null)));
    const held = this.tokens.holds(ref);
    if (held === null) return "no-vault";
    if (!held) return "missing";
    const record = this.tokens.record(ref);
    if (!record || record.kind !== binding.kind || !sameBinding(record, binding))
      return "missing";
    return { ref, origin: record.origin };
  }
}
