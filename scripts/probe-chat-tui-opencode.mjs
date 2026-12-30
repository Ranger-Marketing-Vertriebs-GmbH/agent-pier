// Records the screens of a real OpenCode 2 terminal UI and says what AgentPier reads
// from each. The server, a scripted loopback model, the home and the XDG folders are
// disposable; tmux runs on a private socket. The screens are the source of the
// fixtures under tests/fixtures/tui-input/opencode-*.json.
//
//   AGENTPIER_TEST_OPENCODE=/path/to/opencode \
//     node scripts/probe-chat-tui-opencode.mjs [out] [--theme=name] [--256]
//
// `--theme` picks a built-in OpenCode theme, `--256` a terminal without truecolor.
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import {
  inputHash,
  nativeInputQueue,
} from "../server/features/chat/native-input-queue.js";
import { nativePromptState } from "../server/features/sessions/native-prompt.js";
import { parseSessionActivity } from "../server/features/sessions/session-activity.js";
import { unpackEnvironment } from "../server/lib/unpack-folder.js";
import { realOpenCode } from "../tests/helpers/opencode-real.js";

const [target] = process.argv.slice(2).filter((value) => !value.startsWith("--"));
const out = target ? path.resolve(target) : null;
const theme = process.argv.find((value) => value.startsWith("--theme="))?.slice(8);
const colors256 = process.argv.includes("--256");
const cleanups = [];
const context = {
  after: (cleanup) => cleanups.push(cleanup),
  skip: (reason) => console.error(reason),
};
const socket = `ap-probe-opencode-${process.pid}`;
const execute = promisify(execFile);
// Looked up on this process's PATH: the disposable home's PATH is a minimal one.
const tmuxBinary = (await execute("/usr/bin/which", ["tmux"])).stdout.trim();

try {
  const real = await realOpenCode(context, { config: { permission: "ask" } });
  if (!real) process.exitCode = 2;
  else await probe(real);
} finally {
  await execute(tmuxBinary, ["-L", socket, "kill-server"]).catch(() => {});
  for (const cleanup of cleanups) await cleanup();
}

async function probe({ bin, env, home, work, serve }) {
  const server = await serve();
  const id = `ses_probe${Date.now()}`;
  await server.client.post("/api/session", { id, location: { directory: work } });
  // The tmux server inherits this environment, so the password stays out of argv.
  const paneEnv = {
    ...env,
    // Not the shared temporary folder, where a sandboxed session could put a library.
    ...unpackEnvironment(path.join(home, "agentpier")),
    TERM: "xterm-256color",
    ...(colors256 ? {} : { COLORTERM: "truecolor" }),
    ...(theme && {
      OPENCODE_CLI_CONFIG_CONTENT: JSON.stringify({ theme: { name: theme } }),
    }),
    OPENCODE_SERVER_PASSWORD: server.password,
  };
  const tmux = async (...args) =>
    (
      await execute(tmuxBinary, ["-L", socket, "-f", "/dev/null", ...args], {
        env: paneEnv,
        cwd: work,
      })
    ).stdout;
  await tmux(
    ...["new-session", "-d", "-s", "tui", "-x", "120", "-y", "35"],
    ...[bin, "--server", server.url, "--session", id],
  );
  const pid = Number(await tmux("display-message", "-p", "-t", "tui", "#{pane_pid}"));
  // Closing tmux alone leaves the TUI running.
  cleanups.push(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* Gone already. */
    }
  });
  const snapshot = async () => {
    const raw = await tmux("capture-pane", "-e", "-p", "-t", "tui");
    const format = "#{cursor_x} #{cursor_y} #{pane_width} #{pane_height}";
    const [cursorX, cursorY, width, height] = (
      await tmux("display-message", "-p", "-t", "tui", format)
    )
      .trim()
      .split(" ")
      .map(Number);
    return { raw, pane: { cursorX, cursorY, width, height } };
  };
  const second = inputHash("AP_PROBE_SECOND");
  const record = async (name, expected) => {
    let screen;
    for (const deadline = Date.now() + 20000; ;) {
      await sleep(700);
      screen = await snapshot();
      if (!expected || screen.raw.includes(expected)) break;
      if (Date.now() > deadline) throw Error(`${name}: ${expected} never appeared`);
    }
    if (out) {
      await fs.mkdir(out, { recursive: true });
      await fs.writeFile(path.join(out, `${name}.json`), `${JSON.stringify(screen)}\n`);
    }
    console.log(
      JSON.stringify({
        name,
        prompt: nativePromptState("opencode", screen).state,
        activity: parseSessionActivity("opencode", screen.raw).state,
        queued: nativeInputQueue("opencode", screen.raw, screen.pane).includes(second),
      }),
    );
  };
  const keys = (...names) => tmux("send-keys", "-t", "tui", ...names);
  const type = (text) => tmux("send-keys", "-l", "-t", "tui", "--", text);
  const submit = async (text) => {
    await type(text);
    await sleep(300);
    await keys("Enter");
  };
  await record("idle", "ctrl+p");
  await type("AP_PROBE_DRAFT");
  await record("draft", "AP_PROBE_DRAFT");
  await keys("C-u");
  await submit("/models");
  await record("model", "esc");
  await keys("Escape");
  await sleep(500);
  await submit('TOOL:shell {"command":"echo AP_PROBE","description":"Echo"}');
  await record("permission", "Permission required");
  await keys("Right", "Right", "Enter");
  await sleep(1500);
  await submit(
    'TOOL:question {"questions":[{"question":"Which color?","header":"Color",' +
      '"options":[{"label":"Red","description":"Warm"}]}]}',
  );
  // Under an ask-all rule the question tool asks for itself first.
  await record("question-permission", "Permission required");
  await keys("Enter");
  await record("question", "dismiss");
  await keys("Escape");
  await sleep(1500);
  await submit("AP_PROBE_HOLD SLOW");
  await record("busy", "interrupt");
  await submit("AP_PROBE_SECOND");
  await record("queued", "AP_PROBE_SECOND");
}
