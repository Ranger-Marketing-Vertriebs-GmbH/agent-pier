export const BAKED_URL = "__AGENTPIER_BRIDGE_URL__";

export async function main(argv, { stdout = process.stdout } = {}) {
  if (argv[0] === "version") {
    stdout.write(`${BAKED_URL}\n`);
    return 0;
  }
  return 2;
}
