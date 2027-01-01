/** Messages of the pipeline schedules (pipeline-schedules routes and run-schedules.js). */
export const pipelineSchedules = Object.freeze({
  notFound: "Dieser Zeitplan existiert nicht mehr.",
  invalidWhen:
    "Ein Zeitplan braucht eine Uhrzeit und läuft täglich, an Werktagen oder an einem Wochentag.",
  invalidPaused: "Ob der Zeitplan pausiert ist, muss ja oder nein sein.",
  tooMany: "Dieses Projekt hat bereits 20 Zeitpläne.",
  unfinished:
    "Der letzte Lauf dieses Zeitplans ist noch nicht beendet. Schließe ihn ab oder brich ihn ab, bevor du einen neuen startest.",
});
