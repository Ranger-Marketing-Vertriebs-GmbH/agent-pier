import { clearContext, resetPresentation, validResetContext } from "./chat-reset.js";
import { chatDeliveryCopy as copy } from "../../lib/i18n/messages/chat.js";
import { browserUuid } from "../../lib/browser-uuid.js";
import { reusedDraft } from "./chat-draft-reuse.js";
import { withStopNotes } from "./stop-notes.js";
import { deliveryContentMatches, queuedImagesUnique } from "./delivery-content.js";
import {
  confirmationFields,
  delivered,
  dismissed,
  receiptAdvances,
  releasesComposer,
  retainRecent,
  supersededByHistory,
} from "./delivery-confirmation.js";

export const deliveryScope = (session) =>
  JSON.stringify([
    session.id,
    session.deliveryAccountId || session.accountId,
    session.tool,
    session.createdAt || null,
  ]);
const empty = () => ({
  epoch: "initial",
  revision: 0,
  text: "",
  attachments: [],
  outbox: null,
  recent: [],
  reset: null,
  resetSequence: 0,
  storageError: "",
});
const manifest = (attachments) =>
  attachments.map(({ key, name, path }) => ({ key, name, path }));
const predatesDelivery = (item, message) => {
  const startedAt = item.observation?.startedAt ?? Date.parse(item.clientCreatedAt);
  const timestamp =
    typeof message.timestamp === "number"
      ? message.timestamp
      : Date.parse(message.timestamp);
  return (
    Number.isFinite(startedAt) && Number.isFinite(timestamp) && timestamp < startedAt
  );
};

// Matching is presentation-only: native text is NOT an acknowledgement of delivery.
// Consume rows once so two identical outgoing messages cannot both match one row.
export function deliveryMatches(items, messages) {
  const matches = new Map(
    items
      .filter((item) => item.matchedMessageId)
      .map((item) => [item.id, item.matchedMessageId]),
  );
  const used = new Set(matches.values());
  for (const item of items) {
    if (matches.has(item.id)) continue;
    const match = messages.find(
      (message) =>
        message.role === "user" &&
        !used.has(message.id) &&
        !predatesDelivery(item, message) &&
        !item.baselineIds.includes(message.id) &&
        (!Number.isFinite(item.observation?.startedAt) ||
          (typeof message.timestamp === "number"
            ? message.timestamp
            : Date.parse(message.timestamp)) >= item.observation.startedAt) &&
        deliveryContentMatches(item, message) &&
        (!message.claudeImageInput || queuedImagesUnique(item, message, items, messages)),
    );
    if (match) {
      used.add(match.id);
      matches.set(item.id, match.id);
    }
  }
  return matches;
}

export function visibleDeliveries(items, messages) {
  const matches = deliveryMatches(items, messages);
  return items.filter((item) => !matches.has(item.id));
}

// Saved handoff notices have no trustworthy legacy timestamps. Group them by
// their recorded status, outside the native timeline. `earlier`: older pages exist.
export function deliveryNotices(delivery, messages, position = "current", earlier) {
  const items = [...delivery.recent, ...(delivery.outbox ? [delivery.outbox] : [])];
  const visible = new Set(visibleDeliveries(items, messages).map((item) => item.id));
  return items.filter((item) => {
    if (item.resetContext && delivered(item.status)) return false;
    const current = item.id === delivery.outbox?.id;
    const shown = visible.has(item.id) && !supersededByHistory(item, messages, earlier);
    if (!shown && !current && delivered(item.status)) return false;
    const saved =
      !current && delivered(item.status) && item.clientCreatedAt === undefined;
    return position === "earlier" ? saved : !saved;
  });
}

function validate(value, scope) {
  if (
    value.version !== 1 ||
    typeof value.text !== "string" ||
    value.text.length > 32000 ||
    !Array.isArray(value.attachments) ||
    value.attachments.length > 8 ||
    value.attachments.some(
      (a) => !a || [a.key, a.name, a.path].some((s) => typeof s !== "string"),
    ) ||
    (value.resetSequence !== undefined &&
      (!Number.isSafeInteger(value.resetSequence) || value.resetSequence < 0)) ||
    !Array.isArray(value.recent)
  )
    throw Error("Invalid draft");
  if (
    value.reset != null &&
    (!validResetContext(value.reset) ||
      typeof value.reset.deliveryId !== "string" ||
      !["requested", "confirmed"].includes(value.reset.status))
  )
    throw Error("Invalid reset request");
  for (const item of [...value.recent, ...(value.outbox ? [value.outbox] : [])]) {
    if (
      !item ||
      typeof item.id !== "string" ||
      typeof item.text !== "string" ||
      item.text.length > 32000 ||
      item.scope !== scope ||
      !Array.isArray(item.baselineIds) ||
      (item.resetContext != null && !validResetContext(item.resetContext)) ||
      (item.matchedMessageId !== undefined && typeof item.matchedMessageId !== "string")
    )
      throw Error("Invalid outbox");
  }
  return { ...empty(), ...value, storageError: "" };
}

/** Cross-tab write-ahead store. Await durable enqueue before any POST. */
export class ChatDraft {
  constructor(storage, scope, lock) {
    this.lock = lock;
    this.unsaved = {};
    this.editVersion = 0;
    this.pendingEdits = new Map();
    this.storage = storage;
    this.scope = scope;
    this.key = `agentpier.chat.v1:${scope}`;
    this.journalPrefix = `${this.key}:journal:`;
    // Journal names are not credentials. Older contexts can still retain drafts
    // and show a useful send error when cryptographic message IDs are unavailable.
    this.writer = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    this.listeners = new Set();
    this.snapshot = empty();
    this.reload();
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  publish(value) {
    // Controlled inputs must reflect typing synchronously, even while a previous
    // write waits for another tab. Never overlay edits onto an immutable outbox.
    this.snapshot = { ...value };
    if (!value.outbox)
      for (const patch of this.pendingEdits.values()) Object.assign(this.snapshot, patch);
    for (const listener of this.listeners) listener();
  }
  read() {
    const raw = this.storage.getItem(this.key);
    const saved = raw === null ? empty() : validate(JSON.parse(raw), this.scope);
    if (!saved.outbox) {
      const journals = this.journalKeys().sort();
      for (const key of journals) {
        if (!key.startsWith(`${this.journalPrefix}${saved.epoch}:`)) continue;
        const rawJournal = this.storage.getItem(key);
        if (rawJournal === null) continue;
        const journal = validate(JSON.parse(rawJournal), this.scope);
        if (!Number.isSafeInteger(journal.revision) || journal.revision < 1)
          throw Error("Invalid draft journal");
        if (journal.epoch === saved.epoch && journal.revision > saved.revision) {
          saved.text = journal.text;
          saved.attachments = journal.attachments;
          saved.revision = journal.revision;
        }
      }
    }
    // Completed-file manifests are durable; previews stay in this tab's memory.
    saved.attachments = saved.attachments.map((attachment) => {
      const local = this.snapshot.attachments.find(
        (item) => item.key === attachment.key && item.path === attachment.path,
      );
      return local?.previewUrl
        ? { ...attachment, previewUrl: local.previewUrl }
        : attachment;
    });
    return saved;
  }
  journalKeys() {
    const keys = [];
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index);
      if (key?.startsWith(this.journalPrefix)) keys.push(key);
    }
    return keys;
  }
  pruneJournals(saved) {
    // Journal keys are immutable per edit: deleting an obsolete key cannot erase
    // a concurrent tab's newer edit, which always receives a different key.
    try {
      for (const key of this.journalKeys()) {
        const journal = JSON.parse(this.storage.getItem(key));
        if (
          journal &&
          (journal.epoch !== saved.epoch || journal.revision <= saved.revision)
        )
          this.storage.removeItem(key);
      }
    } catch {
      /* Cleanup must not turn a durable write into a failed send. */
    }
  }
  adopt(saved) {
    if (saved.outbox) this.unsaved = {};
    this.publish({
      ...saved,
      ...this.unsaved,
      // Reading successfully does not make this tab's failed edits durable.
      storageError: Object.keys(this.unsaved).length ? copy.storageFailed : "",
    });
  }
  reload = () => {
    try {
      const saved = this.read();
      this.corrupt = false;
      this.adopt(saved);
    } catch {
      this.corrupt = true;
      this.publish({ ...this.snapshot, storageError: copy.storageUnreadable });
    }
  };
  async mutate(operation) {
    if (this.corrupt) return null;
    try {
      if (!this.lock) throw Error("Cross-tab locking unavailable");
      return await this.lock(this.key, () => {
        let saved;
        try {
          saved = this.read();
        } catch {
          this.corrupt = true;
          this.publish({ ...this.snapshot, storageError: copy.storageUnreadable });
          return null;
        }
        return operation(saved);
      });
    } catch {
      this.publish({ ...this.snapshot, storageError: copy.storageFailed });
      return null;
    }
  }
  write(next, { preserveDraft = false } = {}) {
    if (this.corrupt) return false;
    try {
      this.storage.setItem(
        this.key,
        JSON.stringify({
          ...next,
          version: 1,
          attachments: manifest(next.attachments),
          storageError: "",
        }),
      );
      if (preserveDraft) this.adopt(next);
      else this.publish({ ...next, storageError: "" });
      this.pruneJournals(next);
      return true;
    } catch {
      this.publish({ ...this.snapshot, storageError: copy.storageFailed });
      return false;
    }
  }
  change(patch) {
    if (this.snapshot.outbox || this.corrupt) return Promise.resolve();
    let current;
    try {
      current = this.read();
    } catch {
      this.corrupt = true;
      this.publish({ ...this.snapshot, storageError: copy.storageUnreadable });
      return Promise.resolve();
    }
    if (current.outbox) {
      this.adopt(current);
      return Promise.resolve();
    }
    const version = ++this.editVersion;
    this.pendingEdits.set(version, patch);
    // A storage event from another tab may still be queued. Preserve its durable
    // fields and overlay only this tab's actual edits before journaling.
    this.publish({ ...current, ...this.unsaved });
    const journal = {
      ...empty(),
      version: 1,
      epoch: current.epoch,
      revision: Math.max(current.revision, this.snapshot.revision) + 1,
      text: this.snapshot.text,
      attachments: manifest(this.snapshot.attachments),
    };
    try {
      // This private, immutable edit record survives immediate reload, even if
      // the asynchronous shared-record lock has not run before page teardown.
      this.storage.setItem(
        `${this.journalPrefix}${journal.epoch}:${this.writer}:${version}`,
        JSON.stringify(journal),
      );
    } catch {
      this.unsaved = { ...this.unsaved, ...patch };
      this.publish({ ...this.snapshot, storageError: copy.storageFailed });
    }
    return this.mutate((saved) => {
      this.pendingEdits.delete(version);
      if (saved.outbox || saved.epoch !== journal.epoch) {
        this.unsaved = {};
        this.adopt(saved);
        return;
      }
      // A queued older callback must commit the newest durable journal, not
      // roll the shared draft back to its own earlier keystroke.
      const edits = saved.revision >= journal.revision ? {} : this.unsaved;
      const next = { ...saved, ...edits };
      if (this.write(next)) this.unsaved = {};
      else {
        this.unsaved = {
          ...this.unsaved,
          ...Object.fromEntries(
            Object.keys(patch).map((key) => [key, this.snapshot[key]]),
          ),
        };
        this.publish({ ...this.snapshot, storageError: copy.storageFailed });
      }
    }).finally(() => this.pendingEdits.delete(version));
  }
  // `own` sends that text instead of the draft, which then stays in the composer.
  enqueue(id, messages, context = {}, own = null) {
    return this.mutate((saved) => {
      // `recent`: another tab was faster with the same answer to a question card.
      if (saved.outbox || saved.recent.some((item) => item.id === id)) {
        this.adopt(saved);
        return saved.outbox;
      }
      const next = { ...saved, ...this.unsaved };
      const source = own === null ? next : { ...next, text: own, attachments: [] };
      const { attachments } = source;
      const { text, stopNoteIds } = withStopNotes(source, context.stopNotes);
      const body = attachments.length
        ? [text.trimEnd(), ...attachments.map((a) => a.path)].filter(Boolean).join("\n")
        : text;
      if (!body.trim() || body.length > 32000) return null;
      const resetContext = clearContext(body, context, messages);
      if (resetContext) {
        next.resetSequence++;
        resetContext.sequence = next.resetSequence;
      }
      const outbox = {
        id,
        clientCreatedAt: new Date().toISOString(),
        text: body,
        displayText: [text, ...attachments.map((a) => `📎 ${a.name}`)]
          .filter(Boolean)
          .join("\n\n"),
        scope: this.scope,
        attachments: manifest(attachments),
        attemptId: id,
        baselineIds: messages.filter((m) => m.role === "user").map((m) => m.id),
        status: "waiting",
        resetContext,
        stopNoteIds,
        ...(own !== null && { ownText: true }),
      };
      if (!this.write({ ...next, outbox, epoch: browserUuid(), revision: 0 }))
        return null;
      this.unsaved = {};
      return outbox;
    });
  }
  retryAbsent(messages, context = {}) {
    return this.mutate((saved) => {
      if (saved.outbox?.status !== "absent") return null;
      const resetContext = clearContext(saved.outbox.text, context, messages);
      const resetSequence = saved.resetSequence + (resetContext ? 1 : 0);
      if (resetContext) resetContext.sequence = resetSequence;
      const outbox = {
        ...saved.outbox,
        resetContext,
        baselineIds: messages.filter((m) => m.role === "user").map((m) => m.id),
      };
      return this.write({ ...saved, resetSequence, outbox }) ? outbox : null;
    });
  }
  beginRecovery(id, attemptId, mode) {
    return this.mutate((saved) => {
      const item =
        saved.outbox?.id === id
          ? saved.outbox
          : saved.recent.find((entry) => entry.id === id);
      if (!item || !["uncertain", "rejected", "handed-off"].includes(item.status))
        return null;
      // An unanswered request survives reload and is replayed only after a click.
      const next = {
        ...item,
        recoveryAttempt: item.recoveryAttempt || {
          attemptId,
          expectedAttemptId: item.attemptId || item.id,
          mode,
        },
      };
      return this.write(
        {
          ...saved,
          outbox: saved.outbox?.id === id ? next : saved.outbox,
          recent: saved.recent.map((entry) => (entry.id === id ? next : entry)),
        },
        { preserveDraft: true },
      )
        ? next
        : null;
    });
  }
  receipt(receipt) {
    return this.mutate((saved) => {
      const pending = saved.outbox?.id === receipt.deliveryId;
      const item = pending
        ? saved.outbox
        : saved.recent.find((entry) => entry.id === receipt.deliveryId);
      if (!item) {
        this.adopt(saved);
        return;
      }
      // A delayed read in another tab cannot roll back any earlier attempt.
      const currentAttemptId = item.attemptId || item.id;
      const attemptIds = item.attemptIds || [...new Set([item.id, currentAttemptId])];
      const incomingAttemptId = receipt.attemptId || item.id;
      if (
        incomingAttemptId !== currentAttemptId &&
        attemptIds.includes(incomingAttemptId)
      )
        return;
      // Terminal outcomes are final for this attempt (a handoff may still be
      // accepted or hook-blocked). A retry may advance only with its own ID.
      if (
        incomingAttemptId === currentAttemptId &&
        !receiptAdvances(item.status, receipt)
      )
        return;
      const resolved =
        delivered(receipt.status) ||
        (receipt.recovery?.requestId === item.recoveryAttempt?.attemptId &&
          Boolean(item.recoveryAttempt));
      const next = {
        ...item,
        attemptId: incomingAttemptId,
        attemptIds: [...new Set([...attemptIds, incomingAttemptId])],
        status: receipt.status,
        observation:
          receipt.observation ||
          (incomingAttemptId === currentAttemptId ? item.observation : undefined),
        error: receipt.error || "",
        reason: receipt.reason || "",
        recovery: receipt.recovery || item.recovery,
        notices: Array.isArray(receipt.notices) ? receipt.notices : [],
        waiting: receipt.status === "pending" ? receipt.waiting || "" : "",
        pasted: receipt.pasted === "images" ? "images" : receipt.pasted !== false,
        recoveryAttempt: resolved ? null : item.recoveryAttempt,
        ...confirmationFields(receipt, item, pending),
        // A hook block says whether its text left the CLI prompt (resend is safe).
        ...(!pending && typeof receipt.released === "boolean"
          ? { released: receipt.released }
          : {}),
      };
      if (
        next.resetContext &&
        next.resetContext.sequence === saved.resetSequence &&
        delivered(next.status) &&
        !delivered(item.status)
      ) {
        saved = {
          ...saved,
          reset: {
            ...next.resetContext,
            deliveryId: item.id,
            status: "requested",
          },
        };
      }
      if (pending && receipt.status === "rejected") {
        // Nothing reached the terminal: the composer gets the text back, unlocked.
        this.write({
          ...saved,
          outbox: null,
          recent: retainRecent([
            ...saved.recent,
            { ...next, attachments: next.attachments || manifest(saved.attachments) },
          ]),
        });
      } else if (pending && releasesComposer(receipt)) {
        // Handed off, uncertain, or held by the server behind a question or an earlier
        // message: either way the composer is free for the next message.
        this.write({
          ...saved,
          ...(!item.ownText && { text: "", attachments: [] }),
          outbox: null,
          // Its text left the composer; "Edit message" may bring it back.
          recent: retainRecent([...saved.recent, { ...next, released: true }]),
        });
      } else {
        this.write(
          {
            ...saved,
            outbox: pending ? next : saved.outbox,
            recent: saved.recent.map((entry) => (entry.id === item.id ? next : entry)),
          },
          { preserveDraft: !pending },
        );
      }
    });
  }
  observeReset(data, restartGeneration = 0) {
    return this.mutate((saved) => {
      if (!saved.reset || restartGeneration < saved.reset.restartGeneration) return;
      const status = resetPresentation(saved.reset, data, restartGeneration);
      if (status === saved.reset.status) return;
      this.write(
        { ...saved, reset: status ? { ...saved.reset, status } : null },
        { preserveDraft: true },
      );
    });
  }
  dismissReset() {
    return this.mutate((saved) => {
      if (saved.reset) this.write({ ...saved, reset: null }, { preserveDraft: true });
    });
  }
  observeMessages(messages) {
    return this.mutate((saved) => {
      const matches = deliveryMatches(saved.recent, messages);
      if (!saved.recent.some((item) => !item.matchedMessageId && matches.has(item.id)))
        return;
      // Retain the receipt and its delivery status. This records presentation
      // evidence only, so old cards cannot reappear when native rows are evicted.
      this.write(
        {
          ...saved,
          recent: saved.recent.map((item) =>
            matches.has(item.id)
              ? { ...item, matchedMessageId: matches.get(item.id) }
              : item,
          ),
        },
        { preserveDraft: true },
      );
    });
  }
  restore(id) {
    return this.mutate((saved) => {
      if (
        saved.outbox?.id === id &&
        // An absent item never reached the server; its draft must stay editable.
        ["uncertain", "rejected", "absent"].includes(saved.outbox.status)
      )
        this.write({
          ...saved,
          outbox: null,
          recent: retainRecent([
            ...saved.recent,
            {
              ...saved.outbox,
              attachments: saved.outbox.attachments || manifest(saved.attachments),
            },
          ]),
        });
      else this.adopt(saved);
    });
  }
  /** Put a message that left the composer and never reached the TUI back. */
  reuse(id) {
    return this.mutate((saved) => {
      const next = reusedDraft(saved, id);
      if (next) this.write(next);
      else this.adopt(saved);
    });
  }
  dismiss(id) {
    return this.mutate((saved) => {
      this.write(dismissed(saved, id), { preserveDraft: true });
    });
  }
}
