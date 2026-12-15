// The live hub: a registry of topics and their instances. A topic id is a name
// (`state`, `session.requests`) or `name:param`, split at the first colon. Each
// subscriber reaches the instance of its topic id and access scope (`scopeKey`), so
// recipients with equal keys share one read and different keys never share a
// payload. A topic the principal may not see resolves exactly like an unknown one.
import { randomUUID } from "node:crypto";
import { ChatSync } from "../chat/chat-sync.js";
import { LiveInstance } from "./live-instance.js";

export const MAX_TOPIC_ID = 200;
export const TOPIC_NAME = /^[a-z][a-zA-Z0-9]*(?:[.-][a-zA-Z0-9]+)*$/;
const MODES = new Set(["state", "rows", "signal"]);
// Revisions of topics nobody subscribes stay known for resubscribes, up to this many.
const MAX_RECORDS = 4096;

/** The frame for a topic id that does not resolve: unknown and denied look alike. */
export const unknownTopic = (topic) => ({
  type: "error",
  topic: typeof topic === "string" ? topic.slice(0, MAX_TOPIC_ID) : "",
  code: "unknown-topic",
});

export class LiveHub {
  constructor({
    debounceMs = 150,
    maxWaitMs = 1000,
    timers = { setTimeout, clearTimeout },
    onError = () => {},
    // Checked before every topic's own authorize: deny by default per principal.
    gate = () => true,
  } = {}) {
    Object.assign(this, { debounceMs, maxWaitMs, timers, onError, gate });
    this.instance = randomUUID();
    this.sync = new ChatSync({});
    this.topics = new Map();
    this.instances = new Map();
    this.byName = new Map();
    this.records = new Map();
    // The highest revision issued: a fresh record starts above every earlier one, so
    // a revision is never reused for a topic id and scope, even after eviction.
    this.highest = 0;
    this.closed = false;
    this.closeListeners = new Set();
  }
  /** Calls `listener` once when the hub closes (at once if it is closed). */
  onClose(listener) {
    if (this.closed) {
      listener();
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }
  /** Registers a topic definition; a second definition of a name throws. */
  define(definition) {
    const { name, mode, param } = definition || {};
    if (typeof name !== "string" || !TOPIC_NAME.test(name))
      throw new Error(`Invalid live topic name: ${name}`);
    if (this.topics.has(name)) throw new Error(`Live topic ${name} is already defined`);
    if (!MODES.has(mode)) throw new Error(`Invalid live topic mode: ${mode}`);
    if (
      typeof definition.authorize !== "function" ||
      typeof definition.scopeKey !== "function"
    )
      throw new Error(`Live topic ${name} needs authorize and scopeKey`);
    if (mode !== "signal" && typeof definition.read !== "function")
      throw new Error(`Live topic ${name} needs read`);
    if (param !== undefined && !(param instanceof RegExp))
      throw new Error(`Live topic ${name} needs a RegExp param`);
    // The parameter must match whole; flags with state (g, y) and multiline (m),
    // which would let `$` match before a newline, are dropped.
    const pattern = param
      ? new RegExp(`^(?:${param.source})$`, param.flags.replace(/[gmy]/g, ""))
      : null;
    this.topics.set(name, { definition, pattern });
  }
  /**
   * Removes the topic `name`: each follower gets the answer for an unknown topic and
   * the topic's instances close; a later `define` of the name works again. Returns
   * whether the name was defined.
   */
  remove(name) {
    if (!this.topics.delete(name)) return false;
    for (const instance of this.named(name)) {
      const subscribers = [...instance.subscribers];
      this.instances.delete(instance.key);
      this.records.delete(instance.key);
      instance.stop();
      for (const subscriber of subscribers) {
        try {
          subscriber.send(unknownTopic(instance.topicId));
        } catch (error) {
          this.onError(error, { topic: instance.topicId });
        }
      }
    }
    this.byName.delete(name);
    return true;
  }
  /**
   * The definition and parameter of `topicId` for `principal`, or null when the id is
   * unknown, too long or malformed, or the principal may not see it.
   */
  resolve(principal, topicId) {
    if (typeof topicId !== "string" || !topicId || topicId.length > MAX_TOPIC_ID)
      return null;
    if (!this.admits(principal, topicId)) return null;
    const colon = topicId.indexOf(":");
    const name = colon < 0 ? topicId : topicId.slice(0, colon);
    const param = colon < 0 ? undefined : topicId.slice(colon + 1);
    const topic = this.topics.get(name);
    if (!topic) return null;
    const { definition, pattern } = topic;
    if (
      param === undefined ? pattern && !definition.paramOptional : !pattern?.test(param)
    )
      return null;
    try {
      if (definition.authorize(principal, param) !== true) return null;
    } catch {
      return null;
    }
    return { definition, param };
  }
  admits(principal, topicId) {
    try {
      return this.gate(principal, topicId) === true;
    } catch {
      return false;
    }
  }
  /**
   * Subscribes `send` to `topicId`. `have` ({instance, revision} or {instance,
   * cursor}) is what the client holds; the first frame is `same`, `delta` or
   * `snapshot` against it. A topic that does not resolve gets `unknownTopic` and
   * nothing else. `discard()` drops the frames the caller still holds back for this
   * subscription (resetWhere). Returns the unsubscribe function.
   */
  subscribe(principal, topicId, have, send, { discard } = {}) {
    if (this.closed) throw new Error("The live hub is closed");
    const resolved = this.resolve(principal, topicId);
    let scopeKey;
    try {
      scopeKey = resolved && resolved.definition.scopeKey(principal, resolved.param);
    } catch {
      scopeKey = null;
    }
    if (typeof scopeKey !== "string") {
      send(unknownTopic(topicId));
      return () => {};
    }
    const key = JSON.stringify([topicId, scopeKey]);
    let instance = this.instances.get(key);
    if (!instance) instance = this.create(key, topicId, scopeKey, resolved);
    const subscriber = { principal, have: plainHave(have), send, discard, key };
    instance.add(subscriber);
    return () => this.drop(instance, subscriber);
  }
  create(key, topicId, scopeKey, { definition, param }) {
    let record = this.records.get(key);
    if (record) this.records.delete(key);
    else record = { revision: this.highest, digest: undefined };
    // Most recently used last, so eviction takes the oldest.
    this.records.set(key, record);
    const instance = new LiveInstance({
      definition,
      topicId,
      param,
      scopeKey,
      instance: this.instance,
      sync: this.sync,
      record,
      onRevision: (revision) => (this.highest = Math.max(this.highest, revision)),
      debounceMs: this.debounceMs,
      maxWaitMs: this.maxWaitMs,
      timers: this.timers,
      onError: this.onError,
    });
    instance.key = key;
    this.instances.set(key, instance);
    if (!this.byName.has(definition.name)) this.byName.set(definition.name, new Set());
    this.byName.get(definition.name).add(instance);
    return instance;
  }
  drop(instance, subscriber) {
    instance.remove(subscriber);
    if (instance.size || this.instances.get(instance.key) !== instance) return;
    this.instances.delete(instance.key);
    const named = this.byName.get(instance.definition.name);
    named?.delete(instance);
    if (named && !named.size) this.byName.delete(instance.definition.name);
    for (const [key] of this.records) {
      if (this.records.size <= MAX_RECORDS) break;
      if (!this.instances.has(key)) this.records.delete(key);
    }
  }
  /** Instances of `name`, all of them or only those of `param`. */
  named(name, param) {
    return [...(this.byName.get(name) || [])].filter(
      (instance) => param === undefined || instance.param === param,
    );
  }
  /** `name` (or `name:param`) changed: recompute and push where someone subscribes. */
  invalidate(name, param) {
    for (const instance of this.named(name, param)) instance.invalidate();
  }
  /**
   * Like invalidate, for the instances of `name` whose parameter (undefined for the
   * bare name) passes `predicate`.
   */
  invalidateWhere(name, predicate) {
    for (const instance of this.named(name))
      if (predicate(instance.param)) instance.invalidate();
  }
  /**
   * The access behind the topics whose definition passes `predicate` changed (owner
   * privacy): synchronously, each instance forgets its value, its subscribers' held
   * frames are discarded and it reads again at once, answering every subscriber with
   * a fresh snapshot; nobody, a late joiner included, gets the earlier value. Records
   * without an instance forget their digest, so a resubscribe never hears `same`.
   */
  resetWhere(predicate) {
    for (const [key, record] of this.records) {
      const name = String(JSON.parse(key)[0]).split(":")[0];
      const definition = this.topics.get(name)?.definition;
      if (definition && predicate(definition)) record.digest = undefined;
    }
    for (const instance of [...this.instances.values()])
      if (predicate(instance.definition)) instance.reset();
  }
  /** A sampled source of `name` may have changed: sample it before the next tick. */
  nudge(name, param) {
    for (const instance of this.named(name, param)) instance.nudge();
  }
  /**
   * Checks every subscription again (after a privacy or account change): one that no
   * longer passes `authorize`, or whose scope changed, gets `revoked` and is dropped.
   */
  reauthorize() {
    for (const instance of [...this.instances.values()])
      for (const subscriber of [...instance.subscribers]) {
        const { definition, param } = instance;
        let allowed = false;
        try {
          allowed =
            this.admits(subscriber.principal, instance.topicId) &&
            definition.authorize(subscriber.principal, param) === true &&
            definition.scopeKey(subscriber.principal, param) === instance.scopeKey;
        } catch {
          allowed = false;
        }
        if (allowed) continue;
        // What was read under the lost access is never answered `same` again.
        instance.record.digest = undefined;
        this.drop(instance, subscriber);
        subscriber.send({ type: "revoked", topic: instance.topicId });
      }
  }
  close() {
    this.closed = true;
    for (const instance of this.instances.values()) instance.stop();
    this.instances.clear();
    this.byName.clear();
    this.records.clear();
    // Drops every row baseline; a later cursor is unknown.
    this.sync = new ChatSync({});
    const listeners = [...this.closeListeners];
    this.closeListeners.clear();
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        this.onError(error, {});
      }
    }
  }
}

/** Only the fields the hub compares, so a client object cannot carry anything else. */
function plainHave(have) {
  if (!have || typeof have !== "object") return undefined;
  const { instance, revision, cursor } = have;
  return {
    instance: typeof instance === "string" ? instance : undefined,
    revision: Number.isSafeInteger(revision) ? revision : undefined,
    cursor: typeof cursor === "string" ? cursor : undefined,
  };
}
