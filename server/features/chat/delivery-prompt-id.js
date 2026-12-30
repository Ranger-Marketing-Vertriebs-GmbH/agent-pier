// The id of a chat message that a CLI's own server takes, made from its delivery's: a
// prompt with a known id is taken once, and the server's event names the delivery.
const PROMPT = /^msg_([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/;

export const promptOfDelivery = (deliveryId) => `msg_${deliveryId.replaceAll("-", "")}`;

/** The delivery id behind a prompt id, or null for another prompt's. */
export const deliveryOfPrompt = (promptId) =>
  (typeof promptId === "string" && PROMPT.exec(promptId)?.slice(1).join("-")) || null;
