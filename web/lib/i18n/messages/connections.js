import * as de from "../de/connections.js";
import * as en from "../en/connections.js";
import { localizedCopy } from "../index.js";
export const connectionCopy = localizedCopy(
  de.connectionCopy,
  en.connectionCopy,
  "connectionCopy",
);
