import { problem } from "../../lib/storage.js";
import { chatDeliveryCopy as copy } from "../../lib/i18n/de/chat-delivery.js";

// Receipt files a redelivery is checking under the session lock, per ChatDelivery:
// from its first read of the receipt until it is done. A dismissal in that window
// would be overwritten by the redelivery's own copy of the receipt.
const checking = new WeakMap();

/** Runs a redelivery's `operation` on receipt `file`; no dismissal may interleave. */
export async function whileRedelivering(delivery, file, operation) {
  if (!checking.has(delivery)) checking.set(delivery, new Set());
  const files = checking.get(delivery);
  files.add(file);
  try {
    return await operation();
  } finally {
    files.delete(file);
  }
}

/** A dismissed delivery is over: no redelivery, no later confirmation, no clearing. */
export const dismissed = (receipt) => Boolean(receipt?.dismissedAt);

/** Refuses the redelivery of a dismissed delivery. */
export function requireOpen(receipt) {
  if (dismissed(receipt)) throw problem(copy.dismissed, 409);
}

/**
 * The owner gives up on a delivery that stayed uncertain or was rejected: it ends
 * for good. The receipt keeps its status and gains `dismissedAt`; no redelivery, no
 * native event and no hook block changes it afterwards. Nothing is read from or
 * written to the terminal, so text that may sit in the TUI prompt stays there. A
 * delivered message has no such state: its receipt is answered unchanged. Repeating
 * the call answers the same without another write.
 */
export async function dismissDelivery(delivery, id, deliveryId, scope) {
  const file = delivery.file(id, deliveryId);
  delivery.checkScope(await delivery.sessions.get(id), scope);
  // No await from here on: the receipt cannot change between this read and the write.
  const receipt = delivery.read(file);
  if (!receipt) throw problem(copy.unknownDelivery, 404);
  if (receipt.scope !== scope) throw problem(copy.scope, 409);
  if (dismissed(receipt)) return delivery.result(receipt, file);
  // A running or held handoff ends by itself or through its own cancel.
  if (delivery.active.has(file) || checking.get(delivery)?.has(file))
    throw problem(copy.recoveryPending, 409);
  if (["handed-off", "accepted"].includes(receipt.status))
    return delivery.result(receipt, file);
  receipt.dismissedAt = Date.now();
  delete receipt.waiting;
  delivery.withdrawAcceptance(id, file, receipt);
  delivery.write(file, receipt);
  return delivery.result(receipt, file);
}
