export const loginMessages = Object.freeze({
  failed: "Anmeldung konnte nicht geprüft werden.",
  required: "Bitte melde dich an.",
  exists: "Das Besitzerkonto wurde bereits angelegt. Bitte melde dich an.",
  invalid: "Benutzername oder Passwort ist falsch.",
  username: "Gib einen Benutzernamen mit 1 bis 100 Zeichen ein.",
  usernameTaken: "Dieser Benutzername ist schon vergeben. Wähle einen anderen.",
  password: "Das Passwort muss 12 bis 1024 Zeichen lang sein.",
  throttled: "Zu viele Anmeldeversuche. Bitte warte eine Minute.",
  setupLocalOnly:
    "Der Besitzer wird direkt auf dem AgentPier-Rechner oder über sein eigenes Tailscale-Konto eingerichtet.",
  setupCodeInvalid:
    "Der Einrichtungscode stimmt nicht. Du findest ihn auf dem AgentPier-Rechner: im Start-Protokoll oder mit agentpier setup-code (im Quellcode-Checkout npm run setup-code).",
});
