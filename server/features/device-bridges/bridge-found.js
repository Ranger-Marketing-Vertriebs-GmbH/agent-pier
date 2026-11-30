import { iphoneList } from "./bridge-iphones.js";
import { phoneList } from "./bridge-phones.js";
import { simulatorList } from "./bridge-simulators.js";

/*
 * What an online device bridge found, per kind, for the hub (bridge-hub.js):
 *
 *   phones      `{ t: "phones", list }`      Android phones (bridge-phones.js)
 *   simulators  `{ t: "simulators", list }`  a Mac's iOS Simulators
 *                                            (bridge-simulators.js)
 *   iphones     `{ t: "iphones", list }`     the iPhones plugged into a Mac
 *                                            (bridge-iphones.js)
 *
 * A link keeps the latest list of each kind (`foundLists()`), and whether one came
 * on it yet (`listed`); the lists go with the link. A kind is taken only from a link
 * whose hello names its capability (`accepts(kind, hello)`): simulators from a Mac
 * that reports `ios-simulator`, iPhones from one that reports `ios-device`.
 * Listeners hear each new list of a bridge (`(bridgeId, list)`), and `[]` when the
 * link of a bridge that had found something ended (`FoundListeners`).
 */
export const FOUND_KINDS = Object.freeze({
  phones: { parse: phoneList, what: "phone", capability: null },
  simulators: { parse: simulatorList, what: "simulator", capability: "ios-simulator" },
  iphones: { parse: iphoneList, what: "iPhone", capability: "ios-device" },
});

/** Whether a link with `hello` reports lists of `kind`. */
export function accepts(kind, hello) {
  const { capability } = FOUND_KINDS[kind];
  return !capability || !!hello?.capabilities?.[capability];
}

/** The lists one link reported. */
export function foundLists() {
  const lists = new Map();
  return {
    /** Keeps the valid entries of `list` as the latest of `kind`, and returns them. */
    set(kind, list) {
      const parsed = FOUND_KINDS[kind].parse(list);
      lists.set(kind, parsed);
      return parsed;
    },
    get: (kind) => lists.get(kind) ?? [],
    /** Whether a list of `kind` came on this link. */
    listed: (kind) => lists.has(kind),
    /** Forgets every list; returns the kinds that had entries. */
    clear() {
      const had = [...lists].filter(([, list]) => list.length).map(([kind]) => kind);
      lists.clear();
      return had;
    },
  };
}

/** The listeners of every kind, across links. */
export class FoundListeners {
  #listeners = new Map(Object.keys(FOUND_KINDS).map((kind) => [kind, new Set()]));
  constructor({ log }) {
    this.log = log;
  }

  /** `listener(bridgeId, list)` hears each list of `kind`; returns its removal. */
  on(kind, listener) {
    const listeners = this.#listeners.get(kind);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  tell(kind, bridgeId, list) {
    for (const listener of [...this.#listeners.get(kind)]) {
      try {
        listener(bridgeId, list);
      } catch (error) {
        this.log(
          `Device bridge ${bridgeId}: a ${FOUND_KINDS[kind].what} listener failed (${error?.code || "error"})`,
        );
      }
    }
  }
}
