import { useSyncExternalStore } from "react";
import { getLanguage, getMessageOverridesVersion, subscribeLanguage } from "./index.js";
import { serverMessagesVersion, subscribeServerMessages } from "../server-messages.js";

export default function useLanguage() {
  // Stored server text switches to English once the lazily loaded catalog arrives.
  useSyncExternalStore(
    subscribeServerMessages,
    serverMessagesVersion,
    serverMessagesVersion,
  );
  // Mods' text overrides notify the language listeners without changing the language.
  useSyncExternalStore(
    subscribeLanguage,
    getMessageOverridesVersion,
    getMessageOverridesVersion,
  );
  return useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
}
