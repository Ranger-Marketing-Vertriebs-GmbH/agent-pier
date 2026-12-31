// Which titles belong to a test file, read from its source: the report prints a title
// only when the file has it, and the unit test of targets.mjs checks the allowed skips.
import { CLIS } from "./targets.mjs";

const call = /(?<![\w.])(?:t\.)?test\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether `title` is that of a `test(` or `t.test(` call in `source`. A placeholder of
 * a template stands for a CLI id or a double-quoted string of the file only, so a title
 * made of anything computed is not known.
 */
export function titleMatcher(source) {
  const patterns = [...source.matchAll(call)].map(([, quote, title]) => {
    const parts = quote === "`" ? title.split(/\$\{[^}]*\}/) : [title];
    const fixed = parts.map((part) => literal(part.replace(/\\(.)/g, "$1")));
    return new RegExp(`^${fixed.join("(.+)")}$`);
  });
  const value = (one) => CLIS.includes(one) || source.includes(`"${one}"`);
  return (title) =>
    patterns.some((pattern) => pattern.exec(title)?.slice(1).every(value));
}
