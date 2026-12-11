// The speech connection (speech-connections.js): the Deepgram key with its settings,
// and the voice that reads agents' replies aloud. It belongs to the server, not to the
// agent feature: dictation in coding sessions uses it while agents are off
// (AGENTPIER-554). The agent feature uses the same instance while it runs
// (assistant-graph.js); what only agents use of it stays theirs: voice messages
// (ChannelService), talk mode and its voice (assistant-talk.js, SpeechOutput) and the
// broker's service door (service-vault-wiring.js).
import { SpeechConnections } from "../features/speech/speech-connections.js";

/**
 * Opens the server's speech connection; a database that cannot be opened leaves it
 * null and adds the operational warning, instead of stopping AgentPier.
 */
export function openSpeech({ config, sshVault, operationalWarnings }) {
  try {
    return new SpeechConnections({
      dataDir: config.dataDir,
      ...(sshVault?.tokenBackend ? { tokens: sshVault.tokenBackend } : {}),
    });
  } catch {
    console.error("AgentPier could not open the speech connection.");
    operationalWarnings?.add("speech-storage");
    return null;
  }
}

/** The speech connection in use: the server's, else the one agents opened for themselves. */
export const currentSpeech = (services) =>
  services.speech ?? services.assistantSpeech ?? null;
