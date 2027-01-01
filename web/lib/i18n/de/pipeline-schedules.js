// Pipelines › Zeitpläne: the list of a project's schedules and the dialog that adds or
// edits one.
export const pipelineSchedulesCopy = {
  tab: "Zeitpläne",
  heading: "Zeitpläne",
  help: (zone) =>
    `Ein Zeitplan stellt seine Pipeline zur festgelegten Zeit in die Warteschlange dieses Projekts. Uhrzeiten gelten in der Zeitzone des Hosts (${zone}).`,
  add: "Zeitplan hinzufügen",
  editTitle: "Zeitplan bearbeiten",
  save: "Zeitplan speichern",
  empty:
    "Noch keine Zeitpläne. Füge einen hinzu, damit eine Pipeline von selbst startet, zum Beispiel jeden Morgen.",
  loading: "Zeitpläne werden geladen …",
  dailyAt: (time) => `Täglich um ${time}`,
  weekdaysAt: (time) => `Montag bis Freitag um ${time}`,
  weeklyAt: (day, time) => `Jeden ${day} um ${time}`,
  nextRun: (time) => `Nächster Lauf: ${time}`,
  lastRun: (time, result) => `Letzter Lauf: ${time} · ${result}`,
  skipped: (time) =>
    `Ausgelassen: ${time}, weil der vorherige Lauf noch nicht beendet war`,
  failed: (time, reason) => `Start fehlgeschlagen: ${time}. ${reason}`,
  runDeleted: "Gelöscht",
  openLastRun: "Letzten Lauf öffnen",
  states: { active: "Aktiv", paused: "Pausiert", failing: "Fehler" },
  rowActions: (name) => `Aktionen für den Zeitplan ${name}`,
  startNow: "Jetzt starten",
  pause: "Pausieren",
  resume: "Fortsetzen",
  deleteTitle: (name) => `Zeitplan für „${name}“ löschen?`,
  deleteBody: "Er startet keine Läufe mehr. Bisherige Läufe bleiben erhalten.",
  repeat: "Wann",
  repeats: { daily: "Täglich", weekdays: "Mo. bis Fr.", weekly: "Wöchentlich" },
  weekday: "Wochentag",
  time: "Uhrzeit",
  timeHelp: (zone) => `Ortszeit des Hosts (${zone}).`,
};
