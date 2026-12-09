import { tokenFileReasonCopy } from "./repositories.js";
export const telegramSendersCopy = {
  title: "Telegram for other people",
  description:
    "Give this agent its own Telegram bot so that people you choose can write to it. Each person has a separate conversation with the agent. Your own AgentPier bot stays separate.",
  boundary:
    "People on this list talk to the agent directly. They can read and use what the agent remembers, and the agent uses its web tools and remote MCP servers for them. It never gets shell, stdio MCP servers, AgentPier's own tools, session tools or chat commands for them.",
  stdioBlocked:
    "This agent has a stdio MCP server, which runs commands on this computer. Remove it before you connect a bot for other people.",
  revocationFailed:
    "A bot or person you removed is still running: the automatic restart could not stop it. Restart the agent service now.",
  removedPending:
    "The agent service still runs a bot or person you removed. Restart it to stop them now.",
  sshBlocked:
    "This agent has SSH accesses. Remove them under Access › SSH/SFTP before you connect a bot for other people.",
  shellBlocked:
    "This agent has shell access. Turn shell off before you connect a bot for other people.",
  token: "Bot token",
  tokenHint:
    "Create a separate bot with BotFather for this agent. Never use your AgentPier bot or another agent's bot.",
  // Where the bot token is kept (service-key-storage.js); the reasons read as GitHub's.
  tokenStorage: {
    vault: "Bot token in the key vault.",
    // A reason code this web app does not know still says the token is a file.
    file: (reason) => {
      const text = Object.hasOwn(tokenFileReasonCopy, reason)
        ? tokenFileReasonCopy[reason]
        : null;
      return text
        ? `Bot token is a readable file: ${text}.`
        : "Bot token is a readable file.";
    },
    missing: "Bot token is no longer in the key vault. Enter it again.",
  },
  replaceToken: "New bot token",
  connect: "Connect bot",
  saveToken: "Replace token",
  disconnect: "Disconnect bot",
  bot: (username) => `Bot @${username}`,
  people: "Allowed people",
  peopleHint:
    "Only these Telegram accounts can write to the bot. Ask each person for their numeric Telegram user ID, for example from @userinfobot. Usernames do not work. Adding or removing people takes effect at once without restarting the agent service, as long as at least one person stays on the list.",
  peopleHintRestart: (runtime) =>
    `Only these Telegram accounts can write to the bot. Ask each person for their numeric Telegram user ID, for example from @userinfobot. Usernames do not work. Adding or removing people restarts this agent in ${runtime} at once, which ends a reply it is still writing.`,
  noPeople: "Nobody can write to the bot yet. Add at least one person.",
  personId: "Telegram user ID",
  personName: "Person",
  addPerson: "Add person",
  remove: "Remove",
  removePerson: (name) => `Remove ${name}`,
  invalidId: "Enter a numeric Telegram user ID.",
  duplicate: "This person is already on the list.",
  voiceOn:
    "Voice messages are transcribed with the Deepgram key from your account settings.",
  voiceOff:
    "Voice messages are not transcribed. Add a Deepgram key in your account settings to turn them on.",
  pending: "Saved changes are not active yet. Restart the agent service to apply them.",
  pendingLive:
    "Saved changes to the allowed people are not active yet. Apply them now; the agent service keeps running.",
  apply: "Apply now",
  status: (state) => `Status: ${state}`,
  states: {
    running: "running",
    starting: "starting",
    error: "error, check the bot token",
    stopped: "agent service stopped",
    pending: "waiting for a restart",
    pendingLive: "waiting to be applied",
    inactive: "inactive",
  },
};
