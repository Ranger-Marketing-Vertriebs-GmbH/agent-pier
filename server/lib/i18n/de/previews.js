export const previews = {
  PREVIEW_NOT_LISTENING: (port) =>
    `Auf Port ${port} lauscht kein Server. Starte den Dev-Server und versuche es erneut.`,
  PREVIEW_PORT_FORBIDDEN: (port) =>
    `Port ${port} kann nicht als Vorschau freigegeben werden (AgentPier selbst, der Vorschau-Portbereich oder ein interner Port).`,
  PREVIEW_RANGE_FULL:
    "Alle Vorschau-Ports sind belegt. Schließe eine Vorschau oder vergrößere den Portbereich in den Einstellungen.",
  PREVIEW_DISABLED:
    "Vorschauen sind ausgeschaltet. Schalte sie unter Einstellungen › Fernzugriff › Vorschauen ein.",
  PREVIEW_UNAVAILABLE:
    "Vorschauen sind über Tailscale nicht erreichbar. Schalte Einstellungen › Fernzugriff › Vorschauen erneut ein oder führe `agentpier tailscale` aus (im Quellcode-Checkout `npm run tailscale`).",
  PREVIEW_INVALID_INPUT: "Prüfe die Vorschau-Angaben.",
  PREVIEW_NOT_FOUND: "Diese Vorschau existiert nicht mehr.",
  accessRevoked: "AgentPier-Zugriff widerrufen oder Session nicht verfügbar.",
  rangeNotNumbers: "Gib für den ersten und den letzten Port ganze Zahlen an.",
  rangeBounds: (low, high) => `Vorschau-Ports müssen zwischen ${low} und ${high} liegen.`,
  rangeOrder: "Der letzte Port darf nicht kleiner als der erste sein.",
  rangeSize: (count) => `Der Bereich darf höchstens ${count} Ports umfassen.`,
  rangeHostPort: (port) => `Der Bereich enthält den Port ${port} von AgentPier selbst.`,
  rangeHostPortListener: (slot, port) =>
    `Port ${slot} geht nicht: Mit Tailscale lauscht seine Vorschau auch 1000 Ports höher, auf ${port}, dem Port von AgentPier selbst.`,
  rangeHttpsPort: (port) => `Der Bereich enthält den Tailscale-HTTPS-Port ${port}.`,
  rangeHttpsPortListener: (slot, port) =>
    `Port ${slot} geht nicht: Mit Tailscale lauscht seine Vorschau auch 1000 Ports höher, auf ${port}, dem Tailscale-HTTPS-Port.`,
  rangePipelines: (start, end) =>
    `Der Bereich überschneidet sich mit den Pipeline-Ports ${start}–${end}.`,
  rangePipelinesListener: (start, end) =>
    `Der Bereich geht nicht: Mit Tailscale lauschen Vorschauen auch 1000 Ports höher und überschneiden sich so mit den Pipeline-Ports ${start}–${end}.`,
  PREVIEW_RANGE_INVALID: "Ungültige Vorschau-Einstellungen.",
  pages: {
    bounceTitle: "Vorschau wird geöffnet …",
    bounceLink: "Weiter zur Vorschau",
    signInTitle: "Bei AgentPier anmelden",
    signInText:
      "Diese Vorschau wird von AgentPier bereitgestellt. Melde dich als Besitzer bei AgentPier an; danach öffnet sich die Vorschau wieder.",
    signInLink: "Bei AgentPier anmelden",
    forbiddenTitle: "Kein Zugriff",
    forbiddenText: "Nur der Besitzer dieses AgentPier kann Vorschauen öffnen.",
    idleTitle: "Auf diesem Port läuft keine Vorschau",
    idleText:
      "Diese Vorschau wurde geschlossen oder ist abgelaufen. Bitte die Session oder den Agenten um einen neuen Link.",
    unreachableTitle: (port) => `Der Server auf Port ${port} antwortet nicht`,
    unreachableText: (label) =>
      `Die Vorschau „${label}“ bleibt geöffnet. Lade diese Seite neu, sobald der Server wieder läuft.`,
    unauthorized: "Anmeldung bei AgentPier erforderlich.",
  },
  telegram: {
    opened: (agent, label, url) => `${agent} hat die Vorschau ${label} geöffnet: ${url}`,
  },
};
