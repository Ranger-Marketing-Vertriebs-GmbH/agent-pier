// Model-looking prose is not an observation. Codex renders its model only in the
// live composer footer below the prompt.
// Codex 0.177 adds "persistent" (GPT-6.3-Astra).
const effort = "default|none|minimal|low|medium|high|xhigh|persistent|max|ultra";
// 0.180.0 adds "fast" for the fast service tier, which some models start with.
const footerModel = new RegExp(`^(.+?) (${effort})(?: fast)?$`);
const label = (value) => /^[A-Za-z0-9][A-Za-z0-9._/:\[\] ()-]{0,299}$/.test(value);

export function codexModelFooter(text) {
  const lines = text.trimEnd().split("\n");
  const prompt = lines.findLastIndex((line) => /^\s*›(?:\s|$)/.test(line));
  // Codex 0.160 prints a key hint ("? for shortcuts", "← for agents · …") below it.
  // 0.180.0 adds notices at the right of that row ("⚠ 1 warning · f2 to view",
  // "∞ Persistent · …"); with a draft they are all the row holds.
  const last =
    lines.length -
    1 -
    (/^ {2}\S.*\bfor (?:shortcuts|agents)(?: {2,}\S.*)?$|^ {3,}\S/.test(lines.at(-1))
      ? 1
      : 0);
  // A long working directory wraps the footer over several rows; a blank row
  // separates the footer from the composer above it.
  let first = last;
  while (first - 1 > prompt + 1 && /^ {2}\S/.test(lines[first - 1] || "")) first--;
  if (
    prompt >= 0 &&
    first > prompt &&
    last - prompt <= 10 &&
    !lines[first - 1].trim() &&
    /^ {2}\S/.test(lines[last])
  ) {
    const footer = lines
      .slice(first, last + 1)
      .map((line) => line.trim())
      .join(" ");
    for (const field of footer.split(/\s+·\s+/)) {
      const match = footerModel.exec(field);
      if (match && label(match[1]))
        return {
          index: first,
          model: match[2] === "default" ? match[1] : `${match[1]} ${match[2]}`,
        };
    }
  }

  return null;
}

export function currentCodexModel(text) {
  return codexModelFooter(text)?.model ?? null;
}
