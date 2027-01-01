// Synthetic frames modeled on Claude Code onboarding screens (2.1.270 and later; the
// theme rows follow 2.1.329, unnumbered with the check mark before the label).
const rule = (width) => "─".repeat(width);
const link = (label) =>
  `]8;id=zaxmda;https://code.claude.com/docs/en/security\\${label}]8;;\\`;
export const themeLabels = [
  "Auto (match terminal)",
  "Dark mode",
  "Light mode",
  "Dark mode (colorblind-friendly)",
  "Light mode (colorblind-friendly)",
  "Dark mode (ANSI colors only)",
  "Light mode (ANSI colors only)",
];
export const themeScreen = (selected = 2, { narrow = false } = {}) => `
 [1mLet's get started.[22m
${
  narrow
    ? " Choose the text style that looks best with your\n terminal"
    : " Choose the text style that looks best with your terminal"
}
 To change this later, run /theme
${themeLabels
  .map(
    (label, index) =>
      ` ${index + 1 === selected ? "[36m❯" : " "} ${index === 1 ? "✔ " : "  "}${label}[39m`,
  )
  .join("\n")}
 ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
  1  function greet() {
  2 -  console.log("Hello, World!");
  2 +  console.log("Hello, Claude!");
  3  }
 ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
  Syntax theme: Monokai Extended (ctrl+t to disable)
`;
export const apiKeyScreen = (selected = "no", { narrow = false } = {}) => `
Welcome to Claude Code v2.1.270
${rule(narrow ? 50 : 120)}
  Detected a custom API key in your environment
${
  narrow
    ? "  ANTHROPIC_API_KEY:\n  sk-ant-...tic-probe-key-000000"
    : "  ANTHROPIC_API_KEY: sk-ant-...tic-probe-key-000000"
}

  Do you want to use this API key?

  ${selected === "yes" ? "❯" : " "} Yes
  ${selected === "no" ? "❯" : " "} No (recommended)

  Enter to confirm · Esc to cancel
`;
export const securityNotesScreen = () => `
Welcome to Claude Code v2.1.270

 Security notes:

 1. Claude can make mistakes.
    You're responsible for Claude's actions and should always
    review them, especially when running code.

 2. Due to prompt injection risks, only use it with code you trust
    Learn more: ${link("https://code.claude.com/docs/en/security")}

 Press Enter to continue…
`;
export const loginScreen = () => `
Welcome to Claude Code v2.1.270

 Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.

 Select login method:

 ❯ 1. Claude account with subscription · Pro, Max, Team, or Enterprise
   2. Anthropic Console account · API usage billing
   3. 3rd-party platform · Amazon Bedrock, Microsoft Foundry, or Vertex AI
`;
export const oauthScreen = () => `
Welcome to Claude Code v2.1.270

 Browser didn't open? Use the url below to sign in (c to copy)

https://claude.com/cai/oauth/authorize?code=true&client_id=synthetic

 Hold Shift (Option in iTerm2, Fn in Terminal.app) while selecting to use your terminal's native copy

 Paste code here if prompted >
`;
export const unknownMenuScreen = () => `
Welcome to Claude Code v2.1.270

 Would you like to enable the synthetic future feature?

 ❯ Yes, enable it
   Not now

 Enter to confirm · Esc to cancel
`;
export const composerScreen = () => `
 ▐▛███▛█   Claude Code v2.1.270
▝▜██████▀  Sonnet 4.6 · API Usage Billing
  ▝▝ ▝▝    ~/project

${rule(120)}
❯
${rule(120)}
  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents
`;
export const permissionScreen = () => `
⏺ Bash(rm -rf build)

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for rm commands in ~/project
   3. No

 Esc to cancel
`;
/** Onboarding phrases quoted inside a running transcript must not block chat. */
export const transcriptLookalikeScreen = () => `
⏺ Read(docs/direct-chat-tui-validation.md)
  ⎿  Security notes: the CLI prints "Press Enter to continue" after
     "Select login method:" and "Detected a custom API key in your environment".
     "Do you want to use this API key?" · "Paste code here if prompted" ·
     Choose the text style that looks best with your terminal · Enter to confirm

${"─".repeat(120)}
❯ 
${"─".repeat(120)}
  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents
`;
/**
 * Captured from Claude Code 2.1.296 (tmux capture-pane -e, 139 columns): theme rows
 * lost their numbers and the current theme's check mark precedes the label.
 */
export const themeScreenV296 = (selected = 2) => {
  const word = (color, text) =>
    text
      .split(" ")
      .map((part) => `\u001b[${color}m${part}\u001b[${color === "1" ? 0 : 39}m`)
      .join(" ");
  const rows = themeLabels.map((label, index) => {
    const cursor = index + 1 === selected;
    const check = index === 1 ? "\u001b[38;2;78;186;101m✔\u001b[39m " : "  ";
    const text = cursor ? word("38;2;177;185;249", label) : label;
    return ` ${cursor ? "\u001b[38;2;177;185;249m❯\u001b[39m" : " "} ${check}${text}`;
  });
  return `${"\n".repeat(16)} Let's get started.

 ${word("1", "Choose the text style that looks best with your terminal")}
 ${word("38;2;153;153;153", "To change this later, run /theme")}

${rows.join("\n")}

 \u001b[38;2;80;80;80m${"╌".repeat(135)}\u001b[39m
 \u001b[2m\u001b[38;2;248;248;242m 1\u001b[0m \u001b[38;2;248;248;242m function greet() {\u001b[39m
 2 -  console.log("Hello, World!");
 2 +  console.log("Hello, Claude!");
 \u001b[2m 3\u001b[0m  }
 \u001b[38;2;80;80;80m${"╌".repeat(135)}\u001b[39m
 \u001b[38;2;153;153;153m Syntax theme: Monokai Extended (ctrl+t to disable)\u001b[39m
`;
};
/**
 * Claude Code's auto mode dialogs: a permission-coloured top rule, a bold title, the body
 * and unnumbered option rows. The question about the default as 2.1.358 draws it, and
 * with the `keys` of 2.1.340 below it; the billing notice from the strings of 2.1.304.
 */
export const earlierAutoModeKeys = "Not answered yet · ↑/↓ to choose · Esc to decline";
export const autoModeDefaultScreen = (
  selected = "accept",
  mode = "manual mode",
  keys = "enter to confirm · esc to decline",
) => `
 ▐▛███▛█   Claude Code v2.1.358
▝▜██████▀  Opus 5.5 · API Usage Billing
  ▝▝ ▝▝    ~/project

${"─".repeat(120)}
  Make auto mode your default permission mode?

  Auto mode lets Claude handle permission prompts automatically. Claude checks each tool call for risky actions and
  prompt injection before executing, runs the ones it assesses as lower-risk, and blocks the rest.

  ${selected === "accept" ? "❯" : " "} Yes, set auto mode as my default permission mode
  ${selected === "decline" ? "❯" : " "} No, keep ${mode}

  ${keys}
`;
/** The classifier billing notice in a running turn, optionally inside a side border. */
export const autoModeBillingScreen = ({ boxed = false, gateway = false } = {}) => {
  const body = [
    "We're changing auto mode to no longer charge for classifier requests in",
    "Claude Code.",
    "",
    gateway
      ? "However, this session isn't eligible because your requests go through a LiteLLM"
      : "However, this session isn't eligible.",
    ...(gateway ? ["gateway, which isn't compatible with this update."] : []),
    "",
    "Nothing breaks: auto mode keeps working, and its classifier requests are billed as",
    "before.",
    "",
    gateway
      ? "To fix it and access the new version of auto mode, ask your gateway to implement:"
      : "If this keeps happening, contact support or your company's admin:",
    "https://code.claude.com/docs/en/auto-mode-classifier-billing",
    "",
    "Enter to continue · Esc to cancel",
  ];
  const frame = boxed
    ? [
        `╭${"─".repeat(96)}╮`,
        ...body.map((line) => `│ ${line.padEnd(94)} │`),
        `╰${"─".repeat(96)}╯`,
      ]
    : [`${"─".repeat(98)}`, ...body.map((line) => ` ${line}`)];
  return `
⏺ Bash(npm test)
  ⎿  Waiting…

${frame.join("\n")}
`;
};
/** The same dialog texts quoted in a running transcript above the composer. */
export const autoModeLookalikeScreen = () => `
⏺ Read(notes.md)
  ⎿  Make auto mode your default permission mode?
     ❯ Yes, set auto mode as my default permission mode
       No, keep manual mode
     We're changing auto mode to no longer charge for classifier requests in Claude Code.
     Nothing breaks: auto mode keeps working, and its classifier requests are billed as before.
     Enter to continue · Esc to cancel

${"─".repeat(120)}
❯ 
${"─".repeat(120)}
  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents
`;
