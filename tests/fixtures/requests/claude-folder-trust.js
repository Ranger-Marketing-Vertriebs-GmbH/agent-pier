export const folderScreen = (cwd = "/fixture/project", selected = "exit") => `
${"─".repeat(50)}
 Accessing workspace:

 ${cwd}

 Quick safety check: Is this a project you
 created or one you trust? (Like your own code, a
 well-known open source project, or work from
 your team). If not, take a moment to review
 what's in this folder first.

 Claude Code'll be able to read, edit, and
 execute files here.

 Security guide

 ${selected === "exit" ? "❯" : " "} No, exit
 ${selected === "trust" ? "❯" : " "} Yes, I trust this folder

 Enter to confirm · Esc to cancel
`;
/**
 * Synthetic frame of Claude Code 2.1.304 with settings warnings printed above the
 * folder-trust dialog, as an owner's permission rules can cause. The rules are made up.
 */
export const folderScreenWithWarnings = (cwd, selected = "exit") => `
 ⚠ Found 2 invalid settings in ~/.claude/settings.json · /doctor for details

   permissions.allow[3]: "Bash(npm run *:*)" uses ":*" after a wildcard; use
   "Bash(npm run *)" instead. The rule was skipped.
   permissions.deny[0]: "Read(./secrets/**" is missing a closing parenthesis.
   The rule was skipped.

 ${"─".repeat(40)}
 Settings warnings do not stop Claude Code.
${folderScreen(cwd, selected)}`;
/** Claude Code 2.1.352 at 100 columns: a new warning line and a lowercase footer. */
export const folderScreen352 = (cwd = "/fixture/project", selected = "exit") => `
${"─".repeat(100)}
 Accessing workspace:

 ${cwd}

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a
 well-known open source project, or work from your team). If not, take a moment to review what's in
 this folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Files here can run code and change settings without asking. Security guide

 ${selected === "exit" ? "❯" : " "} No, exit
 ${selected === "trust" ? "❯" : " "} Yes, I trust this folder

 enter to confirm · esc to cancel
`;
/**
 * Claude Code 2.1.358 at 120 columns: "Trust this folder?", the path, one warning line.
 * At 50 columns (`narrow`) the path wraps behind a bar and "Learn more" has its own row.
 */
export const folderScreen358 = (
  cwd = "/fixture/project",
  selected = "exit",
  { narrow = false, pathRows = [cwd] } = {},
) => `
${"─".repeat(narrow ? 50 : 120)}
 Trust this folder?

${pathRows.map((row) => (narrow ? ` │ ${row}` : ` ${row}`)).join("\n")}

 Files here can run code without asking.${narrow ? "\n" : ""} Learn more

 ${selected === "exit" ? "❯" : " "} No, exit
 ${selected === "trust" ? "❯" : " "} Yes, I trust this folder

 enter to confirm · esc to cancel
`;
/** The styled rows tmux captured from Claude Code 2.1.358 at 50 columns. */
export const folderScreen358Styled = (first, second) =>
  [
    `\x1b[38;5;220m${"─".repeat(50)}`,
    "\x1b[39m \x1b[1m\x1b[38;5;220mTrust this folder?\x1b[0m",
    "",
    ` \x1b[2m│ \x1b[0;1m${first}\x1b[0m`,
    ` \x1b[2m│ \x1b[0;1m${second}\x1b[0m`,
    "",
    " Files here can run code without asking.",
    " \x1b[38;5;248m\x1b]8;id=tq3bj3;https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust\x1b\\Learn more\x1b[39m\x1b]8;;\x1b\\",
    "",
    " \x1b[38;5;153m❯ No, exit\x1b[39m",
    "   Yes, I trust this folder",
    "",
    " \x1b[38;5;248menter to confirm · esc to cancel\x1b[39m",
    "",
  ].join("\n");
