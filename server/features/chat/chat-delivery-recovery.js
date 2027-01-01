import { nativeImageDraft } from "../sessions/native-image-paste.js";
import { sendDirectAgain } from "./chat-delivery-direct.js";
import { serverPrompt } from "../sessions/direct-prompt.js";
import { nativeInputQueue } from "./native-input-queue.js";
import { createHash } from "node:crypto";
import {
  claudeImageMessage,
  missingClaudeImages,
} from "../sessions/claude-image-paste.js";
import { cliDriver } from "../clis/drivers.js";
import { requireOpen, whileRedelivering } from "./chat-delivery-dismiss.js";
import { problem } from "../../lib/storage.js";
import { chatDeliveryCopy as copy } from "../../lib/i18n/de/chat-delivery.js";
import {
  requireChatInput,
  requireCurrentChatInput,
} from "../../application/request-input-guard.js";

/** Journal intents written before bytes that their guard may still refuse. */
export const intents = new Set([
  "server-intent",
  "paste-intent",
  "text-intent",
  "submit-intent",
]);
// Receipts a native acceptance event may still confirm.
export const confirmable = new Set(["handed-off", "uncertain"]);
/** Turn a handed-off or uncertain receipt into accepted; false when it is not. */
export function confirm(receipt, outcome) {
  if (!confirmable.has(receipt.status) || receipt.dismissedAt) return false;
  receipt.status = "accepted";
  receipt.acceptedAt = Date.now();
  if (outcome.queued !== undefined) receipt.queued = outcome.queued;
  delete receipt.reason;
  delete receipt.waiting;
  return true;
}

/** The last proven phase when an intent's guard refused before writing. */
export const provenPhase = {
  "server-intent": "reserved",
  "paste-intent": "reserved",
  "text-intent": "images-pasted",
  "submit-intent": "pasted",
};
/**
 * What a held message still needs by its proven phase: all of it, only the text
 * after its image chips, or only Enter.
 */
export const heldMode = { reserved: "send", "images-pasted": "text", pasted: "submit" };

/**
 * How a retry may continue from the journal, proven by the current composer:
 * resend a message never written, add the text after its own image chips, or
 * only submit the complete draft. Claude image paths appear as chips, so image
 * drafts match with chips in their place. Journals of earlier versions carry
 * only reserved/paste-intent/pasted/submit-intent/submitted; their single-paste
 * Claude drafts have the same chips-first form. Returns a plan or a reason.
 */
async function recoveryPlan(tool, phase, { composer, raw, pane }, text) {
  if (phase === "reserved") return { plan: "resend" };
  // Only the CLI's server may have it, and that takes a message once: never the terminal.
  if (phase === "server-intent") return { plan: "server" };
  if (!["pasted", "images-pasted", "text-intent"].includes(phase))
    return { reason: copy.recoveryUncertain };
  const message = await claudeImageMessage(text);
  // CLIs with image chips compare drafts with the chips in place of the paths.
  const images = cliDriver(tool).tui.images;
  const full = message
    ? images.draft
      ? images.draft(composer, message, { text: message.text })
      : nativeImageDraft(tool, { composer, raw, pane }, message, { text: message.text })
    : composer.state === "text" && composer.text === text;
  let result;
  if (phase === "pasted")
    result = full ? { plan: "submit" } : { reason: copy.recoveryComposer };
  // The text paste may or may not have happened: only its visible result counts.
  else if (phase === "text-intent")
    result = full ? { plan: "submit" } : { reason: copy.recoveryUncertain };
  else
    result =
      (images.draft
        ? images.draft(composer, message)
        : nativeImageDraft(tool, { composer, raw, pane }, message)) ||
      (message && images.chipsOnly?.(raw, pane, message.images.length))
        ? { plan: "text" }
        : { reason: copy.recoveryComposer };
  // A deleted attachment can no longer be compared with its chip.
  if (result.reason && (await missingClaudeImages(text)))
    return { reason: copy.recoveryAttachmentMissing };
  return result;
}

/**
 * Whether the runtime a journal belongs to is the current one. For a message the CLI's
 * server may have, the conversation decides: that knows it after a reload too.
 */
const sameRuntime = ({ journal, observation }, tx) =>
  journal?.phase === "reserved" ||
  (journal?.phase === "server-intent"
    ? Boolean(tx.providerSessionId) &&
      observation?.providerSessionId === tx.providerSessionId
    : Boolean(journal?.generation) && journal.generation === tx.recoveryGeneration);

/**
 * What the CLI's server says of a message it may have: "taken", also once it got the
 * missing one, "missing" or "unknown". With `ask` nothing is sent.
 */
async function askServer(delivery, id, tx, receipt, { text, ask }) {
  const { raw, pane, session, providerSessionId: sessionID } = tx;
  const shown = cliDriver(session.tool).tui.shownPrompt?.(raw, pane) ?? {};
  const prompt = { shown, ...serverPrompt(text, await claudeImageMessage(text)) };
  const { commands } = delivery.requests;
  try {
    const options = { commands, id, sessionID, receipt, prompt, ask };
    return (await sendDirectAgain(options)) ? "taken" : "missing";
  } catch {
    return "unknown";
  }
}

/** Whether the journal allows that Enter reached the terminal. */
export const enterMaySent = (receipt) =>
  ["submit-intent", "submitted"].includes(receipt.journal?.phase);

/** Stable, translatable identifier of a refused or unconfirmed terminal handoff. */
export const deliveryReason = (error) =>
  typeof error?.code === "string" && Object.hasOwn(copy.reasons, error.code)
    ? error.code
    : undefined;

/**
 * What a message keeps waiting for instead of being refused: an AgentPier
 * request (question, permission, startup dialog) or a native Claude question or
 * menu in the terminal. Its journal still proves whether the text was pasted.
 */
export const waitingFor = (code) =>
  code === "CHAT_REQUEST_PENDING"
    ? "request"
    : ["CHAT_QUESTION_OPEN", "CHAT_DIALOG_NOT_CLOSED"].includes(code)
      ? "dialog"
      : code === "CHAT_CLI_STARTING"
        ? "starting"
        : code === "CHAT_QUEUED"
          ? "queue"
          : null;

/** Informational, non-blocking notes on how a message reached the TUI. */
export const noticeRecorder = (receipt) => async (code) => {
  if (!Object.hasOwn(copy.notices, code)) return;
  receipt.notices = [...new Set([...(receipt.notices || []), code])];
};

/**
 * Pasted-but-not-submitted wording for uncertain outcomes, else the plain reason.
 * With only image chips in the prompt (`images-pasted`), the wording says so.
 */
export const reasonText = (code, status, phase) =>
  (status === "uncertain" &&
    phase === "images-pasted" &&
    copy.pastedReasons[code] &&
    (copy.imagesPastedReasons[code] || copy.imagesPasted)) ||
  (status === "uncertain" && copy.pastedReasons[code]) ||
  copy.reasons[code];

export async function recoverDelivery(delivery, id, deliveryId, body) {
  const { attemptId, expectedAttemptId, deliveryScope, text, mode } = body;
  const file = delivery.file(id, deliveryId);
  delivery.file(id, attemptId);
  delivery.file(id, expectedAttemptId);
  if (
    !["check", "retry"].includes(mode) ||
    typeof text !== "string" ||
    text.length > 32000
  )
    throw problem(copy.invalid);
  const hash = createHash("sha256")
    .update(JSON.stringify([text, true]))
    .digest("hex");
  const requestHash = createHash("sha256")
    .update(JSON.stringify([expectedAttemptId.toLowerCase(), deliveryScope, hash, mode]))
    .digest("hex");
  const requestId = attemptId.toLowerCase();
  const replay = (receipt) => {
    if (!receipt || receipt.scope !== deliveryScope || receipt.hash !== hash)
      throw problem(copy.conflict, 409);
    const previous = receipt.recoveries?.[requestId];
    if (!previous) return null;
    if (previous.requestHash !== requestHash) throw problem(copy.conflict, 409);
    return (
      previous.result || {
        ...delivery.result(receipt, file),
        recovery: { action: "blocked", reason: copy.recoveryUncertain, requestId },
      }
    );
  };
  delivery.checkScope(await delivery.sessions.get(id), deliveryScope);
  const stored = delivery.read(file);
  requireOpen(stored);
  const cached = replay(stored);
  if (cached) return cached;
  let blocked = false;
  try {
    await requireChatInput(delivery.requests, id);
  } catch {
    blocked = true;
  }
  const redeliver = async (tx) => {
    delivery.checkScope(tx.session, deliveryScope);
    const receipt = delivery.read(file);
    requireOpen(receipt);
    const previous = replay(receipt);
    if (previous) return previous;
    if (requestId === receipt.deliveryId) throw problem(copy.conflict, 409);
    if (Object.keys(receipt.recoveries || {}).length >= 128)
      throw problem(copy.recoveryLimit, 409);
    if (delivery.active.has(file))
      return {
        ...delivery.result(receipt, file),
        recovery: { action: "blocked", reason: copy.recoveryPending, requestId },
      };
    const current = receipt.attemptId || receipt.deliveryId;
    let reason;
    if (current !== expectedAttemptId.toLowerCase()) reason = copy.recoveryChanged;
    else if (!sameRuntime(receipt, tx)) reason = copy.recoveryRuntime;
    const normalized = text.replace(/\r\n?/g, "\n");
    let plan;
    if (!reason) {
      const result = await recoveryPlan(
        tx.session.tool,
        receipt.journal?.phase,
        tx,
        normalized,
      );
      plan = result.plan;
      reason = result.reason;
    }
    const modeOf = { resend: "send", text: "text", submit: "submit" };
    const finish = (action, explanation, code) => {
      receipt.recovery = {
        action,
        reason: code
          ? reasonText(code, receipt.status, receipt.journal?.phase)
          : explanation,
        requestId,
        ...(code ? { code } : {}),
      };
      const result = { ...delivery.result(receipt, file), recovery: receipt.recovery };
      receipt.recoveries ||= {};
      receipt.recoveries[requestId] = { requestHash, result };
      delivery.write(file, receipt);
      return result;
    };
    // An open request, question or menu holds the redelivery like a fresh send.
    const hold = (waiting, code, proof) => {
      receipt.attemptId = requestId;
      receipt.waiting = waiting;
      receipt.reason = code;
      delivery.active.add(file);
      delivery.held.hold({
        id,
        file,
        receipt,
        text: normalized,
        hash: receipt.hash,
        scope: deliveryScope,
        mode: heldMode[receipt.journal.phase] ?? modeOf[plan],
        proof,
      });
      return finish("held", copy.recoveryHeld);
    };
    if (reason) return finish("blocked", reason);
    if (plan === "server" && mode === "check")
      return finish("none", copy.recoveryReadyServer);
    if (plan === "server") {
      receipt.recoveries ||= {};
      receipt.recoveries[requestId] = { requestHash };
      receipt.attemptId = requestId;
      delivery.write(file, receipt);
      // A missing one overtakes neither held messages nor an open request.
      const wait = delivery.held.busy(id)
        ? copy.recoveryMissingQueued
        : blocked || delivery.requests.hasPending(id)
          ? copy.recoveryMissingRequest
          : null;
      delivery.active.add(file);
      let answer;
      try {
        const options = { text: normalized, ask: Boolean(wait) };
        answer = await askServer(delivery, id, tx, receipt, options);
      } finally {
        delivery.active.delete(file);
      }
      if (answer === "taken") confirm(receipt, {});
      delivery.settleAcceptance(file, receipt);
      if (receipt.status === "accepted") return finish("resent", copy.recoveryTaken);
      return finish(
        "blocked",
        answer === "missing" ? (wait ?? copy.recoveryMissing) : copy.recoveryUncertain,
      );
    }
    // Never overtake held messages: their pasted text could be cleared or
    // submitted out of order. Redelivery waits in the same queue.
    if (mode === "retry" && delivery.held.busy(id)) return hold("queue", "CHAT_QUEUED");
    if (blocked)
      return mode === "check"
        ? finish("blocked", copy.rejected)
        : hold("request", "CHAT_REQUEST_PENDING");
    if (mode === "check")
      return finish(
        "none",
        {
          resend: copy.recoveryReadyResend,
          text: copy.recoveryReadyText,
          submit: copy.recoveryReadySubmit,
        }[plan],
      );
    try {
      requireCurrentChatInput(delivery.requests, id);
      await delivery.models.guardInput(id, tx.session, tx.raw, {
        nativeMenus: true,
      });
    } catch (error) {
      if (error.code === "CHAT_REQUEST_PENDING")
        return hold("request", "CHAT_REQUEST_PENDING");
      return finish("blocked", copy.rejected);
    }
    const submitOnly = plan === "submit";
    receipt.recoveries ||= {};
    receipt.recoveries[requestId] = { requestHash };
    receipt.attemptId = requestId;
    receipt.observation = {
      generation: tx.observationGeneration,
      startedAt: Date.now(),
      providerSessionId: tx.providerSessionId || null,
      hash: receipt.hash,
      baseline: nativeInputQueue(tx.session.tool, tx.raw, tx.pane),
    };
    receipt.status = "uncertain";
    delete receipt.reason;
    delete receipt.notices;
    // Keep the last proven phase until the writer persists its next intent.
    delivery.write(file, receipt);
    delivery.active.add(file);
    let code;
    let proof;
    try {
      const sent = await tx.write(normalized, {
        direct: (prompt) => delivery.direct(id, tx, receipt, prompt),
        beforeImage: () => requireCurrentChatInput(delivery.requests, id),
        onProof: (value) => (proof = value),
        submitOnly,
        ...(plan === "text" ? { resume: "text" } : {}),
        allowComposerDraft: plan === "resend",
        onPhase: async (phase) => {
          if (intents.has(phase)) requireCurrentChatInput(delivery.requests, id);
          if (phase === "submit-intent")
            await delivery.expectAcceptance(
              id,
              file,
              tx.session.tool,
              receipt,
              normalized,
            );
          receipt.journal = { phase, generation: tx.recoveryGeneration };
          delivery.write(file, receipt);
        },
        onRefused: async (phase) => {
          if (phase === "submit-intent") delivery.withdrawAcceptance(id, file, receipt);
          receipt.journal = {
            phase: provenPhase[phase],
            generation: tx.recoveryGeneration,
          };
          delivery.write(file, receipt);
        },
        onNotice: noticeRecorder(receipt),
      });
      receipt.status = "handed-off";
      if (sent?.direct) confirm(receipt, {});
    } catch (error) {
      code = deliveryReason(error);
      if (!enterMaySent(receipt)) delivery.withdrawAcceptance(id, file, receipt);
      receipt.status = receipt.journal.phase === "reserved" ? "rejected" : "uncertain";
      if (code) receipt.reason = code;
    } finally {
      delivery.active.delete(file);
    }
    if (
      receipt.status !== "handed-off" &&
      waitingFor(code) &&
      heldMode[receipt.journal.phase]
    ) {
      if (receipt.journal.phase === "reserved") receipt.status = "pending";
      delivery.withdrawAcceptance(id, file, receipt);
      return hold(waitingFor(code), code, proof);
    }
    const dropped = delivery.settleAcceptance(file, receipt);
    const delivered = ["handed-off", "accepted"].includes(receipt.status);
    const result = finish(
      delivered
        ? { resend: "resent", text: "completed-existing", submit: "submitted-existing" }[
            plan
          ]
        : "blocked",
      delivered
        ? copy.recoveryHandedOff
        : receipt.status === "rejected"
          ? copy.rejected
          : copy.recoveryUncertain,
      delivered ? undefined : code,
    );
    // The clear waits for this lock; the receipt is written by then.
    if (dropped) delivery.block(id, file, dropped);
    return result;
  };
  // From the read of the receipt on, no dismissal may interleave.
  return delivery.sessions.withChatInput(id, (tx) =>
    whileRedelivering(delivery, file, () => redeliver(tx)),
  );
}
