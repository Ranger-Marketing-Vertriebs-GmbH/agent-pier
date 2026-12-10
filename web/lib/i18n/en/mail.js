// Connections › Email accounts: IMAP/SMTP mailboxes the owner adds once and grants to
// agents. The password goes to the server and never comes back.
// Why a password stays a file in vault mode (the server's passwordFileReason).
const passwordFileReasonCopy = {
  insecure: "the account uses an unencrypted connection",
  "proxy-or-ca":
    "AgentPier runs with its own certificate authority, which the key vault does not support yet",
  "update-needed": "the installed key vault is too old and must be set up again",
};

export const mailCopy = {
  add: "Add email account",
  edit: "Edit email account",
  provider: "Provider",
  providers: { gmail: "Gmail", generic: "Other" },
  name: "Name",
  address: "Email address",
  displayName: "Display name",
  displayNameHint: "Shown as the sender name. Optional.",
  username: "Username",
  usernameHint: "Leave empty to sign in with the email address.",
  password: "Password",
  appPassword: "App password",
  passwordKeep: "Leave empty to keep the saved password.",
  passwordAgain:
    "Enter the password again: a saved password only works with the servers it was saved for.",
  passwordAgainVault:
    "Enter the password again: the key vault binds a saved password to its servers and user names.",
  gmailSteps: {
    title: "Set up Gmail in three steps",
    twoStep: "Turn on 2-Step Verification for your Google account.",
    twoStepLink: "Open 2-Step Verification",
    create: "Create an app password named AgentPier and copy it.",
    createLink: "Open app passwords",
    paste:
      "Paste it into App password below; spaces are removed. Then choose Test connection.",
  },
  appPasswordLength: "Gmail app passwords have 16 letters.",
  imap: "IMAP",
  smtp: "SMTP",
  server: { imap: "IMAP server", smtp: "SMTP server" },
  port: { imap: "IMAP port", smtp: "SMTP port" },
  security: { imap: "IMAP security", smtp: "SMTP security" },
  securities: { tls: "TLS", starttls: "STARTTLS", none: "None" },
  saveSent: "Save sent mail to the Sent folder",
  saveSentHint: "Gmail files sent mail itself; other providers usually need this.",
  allowPlaintext: "Allow unencrypted connection",
  plaintextWarning:
    "Unencrypted: the password and every mail travel readable through the network. Use this only inside a network you control.",
  blocked: {
    incomplete: "Fill in name, email address, servers and ports to save.",
    password: "Enter the password to save.",
    plaintext: "Turn on “Allow unencrypted connection” to save.",
  },
  test: "Test connection",
  testing: "Testing …",
  testTitle: "Connection test",
  signedIn: { imap: "IMAP: signed in", smtp: "SMTP: signed in" },
  failedSide: (side, reason) => `${side}: ${reason}`,
  codes: {
    MAIL_AUTH_FAILED: "Sign-in refused: check username and app password.",
    MAIL_TLS_FAILED: "The server's certificate could not be verified.",
    MAIL_UNREACHABLE: "The server cannot be reached.",
    MAIL_TIMEOUT: "The server did not answer in time.",
    MAIL_PROTOCOL: "The server answered unexpectedly.",
    MAIL_PLAINTEXT_REFUSED: "Unencrypted connections are not allowed for this account.",
    MAIL_VAULT_UNREACHABLE: "The key vault does not answer.",
    MAIL_BUSY: "Too many email connections are open right now. Try again in a moment.",
  },
  account: "Account",
  servers: "Servers",
  passwordLabel: "Password",
  passwordStorage: {
    vault: "Password in the key vault.",
    // A reason code this web app does not know still says the password is a file.
    file: (reason) => {
      const text = Object.hasOwn(passwordFileReasonCopy, reason)
        ? passwordFileReasonCopy[reason]
        : null;
      return text ? `Password stays a file: ${text}.` : "Password stays a file.";
    },
    missing: "No password is saved. Enter it again.",
  },
  serverLine: (host, port, security) => `${host}:${port} · ${security}`,
  lastTest: "Last test",
  neverTested: "Not tested yet",
  testedOk: (time) => `Both signed in · ${time}`,
  testedFailed: (time) => `Test failed · ${time}`,
  plaintextShort: "Unencrypted",
  statusOk: "Signed in",
  statusFailed: "Test failed",
  deleteAccount: "Delete email account",
  yes: "Yes",
  no: "No",
  plaintextActive: "This account sends its password and mail unencrypted.",
  deleteTitle: (name) => `Delete email account ${name}?`,
  deleteBody:
    "Agents lose access to this mailbox at once and its saved password is deleted. The mailbox itself stays unchanged.",
  deleteNow: "Delete now",
};
