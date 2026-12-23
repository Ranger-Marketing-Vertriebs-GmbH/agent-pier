// How a model finds and reads skills on OpenClaw 2026.12.18 (upstream docs/tools/
// skills.md): the system prompt's `<available_skills>` directory lists each eligible
// skill as `- "<name>": <description>` (names only when the budget is short), without
// a file location, and the model loads one with `skills_read({ name })`. 2026.11.13
// listed `<name>` and `<location>` and the model read the file with `read`.
const systemText = (input) =>
  (input.messages || [])
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");

/** The skill names the request's system prompt lists, in its order. */
export function listedSkills(input) {
  const block = /<available_skills>\n([\s\S]*?)\n<\/available_skills>/.exec(
    systemText(input),
  )?.[1];
  if (!block) return [];
  return block
    .split("\n")
    .map((line) => /^- "((?:[^"\\]|\\.)+)"/.exec(line)?.[1])
    .filter(Boolean);
}

/** The call that reads the listed skill `name`; undefined while it is not listed. */
export const readListedSkill = (input, name) =>
  listedSkills(input).includes(name)
    ? { name: "skills_read", arguments: { name } }
    : undefined;
