/** Messages of the mod service (mod-service.js). */
export const mods = Object.freeze({
  sessionUnknown: "Diese Session gibt es nicht oder Mods dürfen sie nicht nutzen.",
  notInstalled: "Dieser Mod ist noch nicht installiert. Genehmige ihn zuerst.",
  noPending: "Für diesen Mod wartet keine Anfrage auf Genehmigung.",
  pendingChanged:
    "Die Anfrage dieses Mods hat sich geändert. Prüfe sie erneut, bevor du genehmigst.",
  toolUnknown: "Dieses Mod-Tool gibt es nicht oder es ist hier nicht verfügbar.",
  updateInvalid: "Die Einstellungen des Mods sind ungültig.",
  pendingNewTitle: (name) => `Neuer Mod wartet auf Genehmigung: ${name}`,
  pendingChangeTitle: (name) => `Mod-Änderung wartet auf Genehmigung: ${name}`,
  inboxTitle: (name) => `Mod „${name}“ wartet auf Bestätigung`,
  pendingPreview: "Öffne AgentPier, um den Mod zu prüfen und zu genehmigen.",
  // Mod-Speicher und Manifest (mod-store.js, mod-manifest.js).
  draftRefused: (reason) => `Mod-Entwurf abgelehnt: ${reason}`,
  modUnknown: (id) => `Unbekannter Mod: ${id}`,
  modLimit: (max) =>
    `Es gibt schon ${max} Mods. Lösche einen, bevor du einen weiteren hinzufügst.`,
  revisionUnknown: "Unbekannte Mod-Revision.",
  indexUnreadable: "Der Mod-Index ist nicht lesbar.",
  noPrevious: "Der Mod hat keine vorherige Revision.",
  settingsInvalid: "Ungültige Mod-Einstellungen.",
  settingInvalid: (key) => `Ungültige Mod-Einstellung: ${key}`,
  manifestInvalid: (issue) => `Ungültiges Mod-Manifest: ${issue}`,
  routeTimeout: "Der Mod hat nicht rechtzeitig geantwortet.",
  routeResult: "Der Mod hat mit etwas geantwortet, das kein JSON oder zu groß ist.",
  routeFailed: "Der Mod konnte die Anfrage nicht beantworten.",
  docsMissing: "Diese Dokumentation gibt es in dieser Installation nicht.",
  liveUnknown: "Dieser Mod hat kein solches Live-Thema.",
});
