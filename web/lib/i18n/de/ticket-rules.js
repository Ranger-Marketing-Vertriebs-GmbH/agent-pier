// Label-Regeln im Tickets-Tab eines Projekts: die Regelliste, ihre Zustände und Fehler
// und die Herkunftszeile eines Tickets, das eine Regel in die Warteschlange gestellt hat.
export const ticketRulesCopy = {
  title: "Label-Regeln",
  add: "Label-Regel hinzufügen",
  pause: "Pausieren",
  resume: "Fortsetzen",
  rowActions: (label) => `Aktionen für Label-Regel ${label}`,
  deleteTitle: (label) => `Label-Regel „${label}“ löschen?`,
  deleteBody:
    "Die Regel übernimmt keine Tickets mehr. Schon übernommene Tickets bleiben in der Warteschlange und werden nie erneut übernommen, auch nicht von einer neuen Regel mit diesem Label.",
  empty:
    "Noch keine Label-Regeln. Eine Regel stellt jedes offene Ticket mit ihrem Label einmal in die Warteschlange.",
  picked: (count) =>
    count === 1 ? "1 Ticket übernommen" : `${count} Tickets übernommen`,
  onlyBy: (names, more) =>
    more > 0
      ? `Nur Issues von ${names} und ${more} ${more === 1 ? "weiterem" : "weiteren"}`
      : `Nur Issues von ${names}`,
  paused: "Pausiert",
  active: "Aktiv",
  failing: "Fehler",
  loadFailed: "Die Label-Regeln konnten nicht geladen werden.",
  locked: {
    newerVersion:
      "Die Label-Regeln wurden von einer neueren AgentPier-Version gespeichert. Sie sind aus und schreibgeschützt, bis diese Version wieder läuft.",
    unreadable:
      "Die Datei der Label-Regeln lässt sich nicht lesen. Die Regeln sind aus und schreibgeschützt, bis die Datei lesbar ist und AgentPier neu startet.",
  },
  fromRule: (label) => `Aus der Label-Regel „${label}“`,
  fromDeletedRule: "Aus einer gelöschten Label-Regel",
  capped: {
    github:
      "Nur die neuesten 300 offenen Issues und Pull Requests mit diesem Label werden geprüft; ältere werden nicht übernommen.",
    plane:
      "Nur 500 Work Items, geschlossene eingeschlossen, werden geprüft; Tickets mit diesem Label dahinter werden nicht übernommen.",
  },
  errors: {
    labelGone: "Das Label gibt es in der Ticketquelle nicht.",
    queueFull:
      "Die Warteschlange ist voll. Weitere Tickets werden übernommen, sobald Platz ist.",
    notConnected:
      "Die Ticketquelle oder GitHub ist für dieses Projekt nicht mehr verbunden.",
    projectGone: "Das Projekt gibt es nicht mehr.",
  },
};

// Der Dialog, der eine Label-Regel hinzufügt oder bearbeitet.
export const labelRuleDialogCopy = {
  titleNew: "Label-Regel hinzufügen",
  titleEdit: "Label-Regel bearbeiten",
  source: "Quelle",
  label: "Label",
  labelHint:
    "Name des Labels; Groß- und Kleinschreibung und Leerzeichen am Rand spielen keine Rolle. Offene Tickets, die es schon tragen, werden auch übernommen.",
  authors: "Nur Issues von",
  authorType: "GitHub-Konto",
  authorsOpen:
    "Ohne Auswahl startet jedes Issue mit diesem Label die Arbeit, egal wer es erstellt hat.",
  authorsLimited:
    "Die Regel übernimmt nur Issues, die unter einem dieser GitHub-Namen erstellt wurden. Das Label brauchen sie trotzdem.",
  authorsFull: (max) => `Eine Regel nimmt höchstens ${max} Namen auf.`,
  authorsFailed:
    "Die Namensliste ließ sich nicht von GitHub laden. Du kannst jeden Namen eintippen.",
  authorInRepository: "Im Repository",
  authorOfIssue: "Hat ein offenes Issue",
  authorSelected: "ausgewählt",
  authorRemove: (name) => `${name} entfernen`,
  authorPending: (text) =>
    `„${text}“ ist noch nicht hinzugefügt. Wähle den Namen in der Liste aus oder leere das Feld.`,
  allowMergeWarning:
    "Wer dieses Label setzen kann, kann die Arbeit an seinem Ticket mergen lassen. Nimm ein Label, das nur vertrauenswürdige Personen setzen können.",
  intro:
    "Jedes Ticket, das die Regel übernimmt, kommt in die Warteschlange und läuft mit diesen Einstellungen.",
  paused: "Pausiert",
  pausedHint: "Eine pausierte Regel übernimmt keine Tickets, bis du sie fortsetzt.",
  save: "Regel speichern",
};
