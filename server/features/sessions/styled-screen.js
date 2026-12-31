// The visible screen of a pane with its styles, as every supported tmux gives it to the
// CLIs' screen readers (features/clis/*/tui.js): in the form tmux 3.4 and later print it.
//
// Older releases print the same cells differently (`capture-pane -e -p`):
// - 3.2 and 3.3 name the default colors again after every reset (`ESC[0m ESC[39m ESC[49m`).
// - 3.3 leaves out the blanks at the end of a row and what resets its style there; the
//   next row then starts with that reset. `-N` keeps the styled blanks (a cursor drawn in
//   reverse video, a filled composer), and the rest is worked out here.
// Text from tmux 3.4 on is never touched.

const LEGACY = /^(?:tmux )?3\.([23])/;
const PLAIN = { attributes: [], fg: "39", bg: "49", underline: "59" };

/** Which old form a release (`tmux -V` or `#{version}`) stands for: "3.2", "3.3" or null. */
export const legacyTmux = (version) => {
  const minor = LEGACY.exec(version ?? "")?.[1];
  return minor ? `3.${minor}` : null;
};

/** The tmux command that captures `target`; its output is for `styledScreen` alone. */
export function captureStyled({ legacyTmux: legacy }, target) {
  const capture = ["capture-pane", "-e", "-p", "-t", target];
  if (legacy !== "3.3") return capture;
  const width = ["display-message", "-p", "-t", target, "#{pane_width}", ";"];
  return [...width, ...capture.toSpliced(3, 0, "-N")];
}

/** The screen in the output of `captureStyled`. */
export function styledScreen({ legacyTmux: legacy }, output) {
  if (!legacy) return output;
  if (legacy === "3.2") return output.replace(/\x1b\[[\d;:]*m(?:\x1b\[[\d;:]*m)+/g, once);
  const newline = output.indexOf("\n");
  return closedRows(output.slice(newline + 1), Number(output.slice(0, newline)));
}

/** A run of style sequences without the default colors a reset before them has set. */
function once(run) {
  let reset = false;
  return run.replace(/\x1b\[([\d;:]*)m/g, (sequence, codes) => {
    if (/^0?(?:;|$)/.test(codes)) reset = true;
    return reset && (codes === "39" || codes === "49") ? "" : sequence;
  });
}

const colors = { 3: "fg", 4: "bg", 5: "underline" };
/** The style after one sequence of tmux's: attributes, or a single color. */
function styleAfter(style, codes) {
  const color = /^(?:([345])[89][;:].+|([345])9|([349]|10)[0-7])$/.exec(codes);
  if (color) {
    const kind = color[1] ?? color[2] ?? { 9: "3", 10: "4" }[color[3]] ?? color[3];
    return { ...style, [colors[kind]]: codes };
  }
  const attributes = codes.split(";").filter(Boolean);
  if (attributes[0] !== "0" && attributes.length)
    return { ...style, attributes: [...style.attributes, ...attributes] };
  return { ...PLAIN, attributes: attributes.slice(1) };
}

/** What tmux 3.4 prints between a cell in style `from` and one in style `to`. */
function change(from, to) {
  let before = from;
  let printed = "";
  const lost = from.attributes.some((code) => !to.attributes.includes(code));
  if (lost || (from.underline !== "59" && to.underline === "59")) {
    printed = `\x1b[${["0", ...to.attributes].join(";")}m`;
    before = PLAIN;
  } else {
    const added = to.attributes.filter((code) => !from.attributes.includes(code));
    if (added.length) printed = `\x1b[${added.join(";")}m`;
  }
  for (const kind of ["fg", "bg", "underline"])
    if (before[kind] !== to[kind]) printed += `\x1b[${to[kind]}m`;
  return printed;
}

const wide =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u;
const columns = (text) =>
  [...text.replace(/[\p{M}\p{Cf}\p{Cc}]/gu, "")].reduce(
    (sum, char) => sum + (wide.test(char) ? 2 : 1),
    0,
  );

/** The rows of tmux 3.3, each with the style change it leaves out at its end. */
function closedRows(screen, width) {
  let style = PLAIN; // As tmux 3.3 has it.
  let printed = PLAIN; // As the rows returned so far leave it.
  return screen
    .split("\n")
    .map((row) => {
      let text = "";
      let used = 0;
      for (const [, codes, cells] of row.matchAll(/\x1b\[([\d;:]*)m|([^\x1b]+|\x1b)/g)) {
        if (cells === undefined) {
          style = styleAfter(style, codes);
          continue;
        }
        text += change(printed, style) + cells;
        printed = style;
        used += columns(cells);
      }
      // Default blanks follow, unless the row fills the pane.
      if (used && used < width) {
        text += change(printed, PLAIN);
        printed = PLAIN;
      }
      return text.replace(/ +$/, "");
    })
    .join("\n");
}
