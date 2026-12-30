export const chatDeliveryCopy = {
  recoveryUncertain:
    "It cannot be reliably determined whether the message was already sent. Please check the TUI.",
  recoveryLimit: "Too many recovery attempts for this message. Please check the TUI.",
  recoveryPending: "A handoff attempt is already in progress.",
  recoveryChanged:
    "The delivery state has changed in the meantime. Please refresh the status.",
  recoveryRuntime:
    "The original CLI session can no longer be identified unambiguously. Please check the TUI.",
  recoveryComposer:
    "The TUI input contains different text or cannot be read completely. It was not changed.",
  recoveryAttachmentMissing:
    "An attached image is no longer available, so the TUI input cannot be checked. It was not changed; please check the TUI.",
  recoveryReadyText:
    'The images are still in the TUI. "Deliver again" only adds the text and submits the message.',
  recoveryReadySubmit:
    'The full text is still in the TUI. "Deliver again" only completes the submission.',
  recoveryReadyResend: "The message has not been written yet and can be delivered again.",
  recoveryReadyServer:
    'The CLI\'s server may already have the message. "Deliver again" asks it and only sends the message if it is missing.',
  recoveryMissing:
    "The CLI's server does not have the message. Open its conversation in the terminal and deliver again, or restore it as a draft.",
  recoveryMissingQueued:
    "The CLI's server does not have the message. Other messages are waiting to be delivered; deliver again once they are.",
  recoveryMissingRequest:
    "The CLI's server does not have the message. Answer the open request and deliver again.",
  recoveryTaken: "The CLI's server has accepted the message.",
  recoveryHandedOff: "The message was handed off to the TUI.",
  unknownDelivery: "This delivery is unknown.",
  dismissed: "This delivery was dismissed and is not delivered again.",
  invalid: "Invalid delivery request.",
  scope: "The delivery request does not belong to the current session.",
  conflict: "This delivery ID was already used for a different request.",
  storage: "The delivery receipt cannot be saved or read safely.",
  cancelPasted: "The message is already in the TUI prompt. Remove or send it there.",
  cancelImagesPasted:
    "The attached images are already in the TUI prompt. Remove them or send the message there.",
  recoveryHeld: "The message is waiting and will be delivered once the TUI is free.",
  rejected:
    "The input was rejected before the terminal handoff. Please check the session and pending approvals.",
  uncertain: "The terminal handoff is uncertain. Sending again may duplicate the input.",
  imagesPasted:
    "The attached images are in the TUI prompt, but the message was not completed and not submitted. Check the TUI before sending again.",
  // The same reasons with only the image chips in the prompt (images-pasted).
  imagesPastedReasons: {
    CHAT_PROMPT_CHANGED:
      "The attached images were pasted into the CLI, but the prompt changed while the message waited, so it was not completed and not submitted. Please check the TUI.",
    CHAT_DIALOG_NOT_CLOSED:
      "The attached images are in the TUI prompt, but the message was not completed and not submitted: a CLI dialog is still open. Check the TUI before sending again.",
    CHAT_QUESTION_OPEN:
      "The attached images are in the TUI prompt, but the message was not completed and not submitted: Claude is waiting for an answer to a question. Check the TUI before sending again.",
    CHAT_REQUEST_PENDING:
      "The attached images are in the TUI prompt, but the message was not completed and not submitted: a request is waiting for an answer. Check the TUI before sending again.",
  },
  // The same reasons after the text was pasted but before Enter (uncertain).
  pastedReasons: {
    CHAT_PROMPT_CHANGED:
      "The message was pasted into the CLI, but the prompt changed while it waited, so it was not submitted. Please check the TUI.",
    CHAT_DIALOG_NOT_CLOSED:
      "The message is in the TUI prompt but was not submitted: a dialog is still open in the CLI. Check the TUI before sending again.",
    CHAT_QUESTION_OPEN:
      "The message is in the TUI prompt but was not submitted: Claude is waiting for an answer to a question. Check the TUI before sending again.",
    CHAT_REQUEST_PENDING:
      "The message is in the TUI prompt but was not submitted: a request is waiting for an answer. Check the TUI before sending again.",
    CHAT_COMPOSER_DIALOG:
      "The message was pasted into the CLI but not submitted: Claude is showing a dialog. Check the TUI before sending again.",
    CHAT_COMPOSER_UNAVAILABLE:
      "The message was pasted into the CLI but not submitted: its input field cannot be identified safely. Please check the TUI.",
    CHAT_COMPOSER_NOT_CLEARED:
      "The message was pasted into the CLI but not submitted. Check the TUI before sending again.",
    CHAT_IMAGES_UNCONFIRMED:
      "The message was pasted into the CLI but not submitted: the CLI's input field does not show all attached images. Enlarge the terminal or check the TUI before sending again.",
  },
  // Informational, non-blocking notes on a completed handoff.
  notices: {
    CHAT_APPENDED_TO_DRAFT:
      "Sent together with text that was already in the terminal prompt.",
    CHAT_PROMPT_UNREADABLE:
      "The terminal prompt could not be read; the message was sent together with anything it already contained.",
    CHAT_DIALOG_CLOSED:
      "An open Claude menu (such as rewind or the model picker) was closed with Esc before sending.",
    CHAT_IMAGES_MAYBE_MISSING:
      "The CLI did not show all attached images before sending; some images may be missing.",
  },
  reasons: {
    CHAT_PROMPT_CHANGED:
      "The message was pasted into the CLI, but the prompt changed while it waited, so it was not submitted. Please check the TUI.",
    CHAT_QUEUED:
      "The message was waiting behind an earlier message and has not been typed yet. Send it again.",
    CHAT_IMAGES_TOO_LARGE:
      "The attached images are too large for Codex together (about 24 MB at most per message). The message was not sent and is back in the chat; send fewer or smaller images.",
    CHAT_CANCELLED: "Cancelled before the message was typed into the TUI.",
    CHAT_DIALOG_NOT_CLOSED:
      "The message was waiting for a CLI dialog and has not been typed yet. Answer or close the dialog in the terminal, then send it again.",
    CHAT_QUESTION_OPEN:
      "The message was waiting for a question in the TUI to be answered and has not been typed yet. Answer it in the terminal, then send it again.",
    CHAT_REQUEST_PENDING:
      "The message was waiting for an open request to be answered and has not been typed yet. Send it again once the request is answered.",
    CHAT_CLI_STARTING:
      "The message was waiting for the CLI to finish starting and has not been typed yet. Send it again once the CLI shows its prompt.",
    CHAT_COMPOSER_DIALOG:
      "Claude is showing a dialog or picker. The message was not sent; answer or close the dialog in the TUI.",
    CHAT_COMPOSER_UNAVAILABLE:
      "Claude's input field cannot be identified safely. The message was not sent; please check the TUI.",
    CHAT_COMPOSER_NOT_CLEARED:
      "The existing draft in Claude's input field could not be replaced safely. The message was not sent; please check the TUI.",
    CHAT_SUBMIT_UNCONFIRMED:
      "The CLI did not confirm that it accepted the message. Check the TUI before sending again.",
    CHAT_IMAGES_UNCONFIRMED:
      "The CLI did not confirm that all attached images were accepted. Check the TUI before sending again.",
    CHAT_HOOK_BLOCKED:
      "A hook in the CLI blocked the message. It was not sent and is back in the chat, so you can edit it or send it again.",
    CHAT_HOOK_BLOCKED_DRAFT:
      "A hook in the CLI blocked the message. It was not sent, but its text may still be in the CLI's input field, which AgentPier left unchanged. Empty the input field in the TUI before sending it again.",
  },
};
