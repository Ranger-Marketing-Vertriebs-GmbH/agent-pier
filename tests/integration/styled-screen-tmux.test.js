// The tmux installed here prints recorded CLI screens; whatever its release, AgentPier
// reads them as tmux 3.4 and later give them (server/features/sessions/styled-screen.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { SessionManager } from "../../server/features/sessions/session-manager.js";
import { inspectChatComposer } from "../../server/features/sessions/session-chat-input.js";
import { nativePromptState } from "../../server/features/sessions/native-prompt.js";
import { parseSessionActivity } from "../../server/features/sessions/session-activity.js";
import { currentModel } from "../../server/features/models/model-parser.js";
import "../helpers/tmux-reaper.js";

const fixtures = new URL("../fixtures/tmux-screens/", import.meta.url);

test("recorded screens read the same through the installed tmux", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apst-"));
  const manager = new SessionManager({ dataDir: root });
  t.after(async () => {
    await manager.tmux(["kill-server"]).catch(() => {});
    fs.rmSync(path.dirname(manager.socketPath), { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  await manager.ready;
  for (const name of fs.readdirSync(fixtures).filter((file) => file.includes("3.3a"))) {
    const cli = name.split("-")[0];
    const { screens } = JSON.parse(fs.readFileSync(new URL(name, fixtures)));
    for (const [key, { pane, current }] of Object.entries(screens)) {
      const rows = current.replace(/\n$/, "").split("\n");
      const height = Math.max(pane.height, rows.length);
      const file = path.join(root, "screen");
      fs.writeFileSync(file, rows.join("\r\n"));
      await manager.tmux([
        ...[
          "new-session",
          "-d",
          "-s",
          "screen",
          "-x",
          `${pane.width}`,
          "-y",
          `${height}`,
        ],
        `cat '${file}'; exec sleep 60`,
      ]);
      const text = (screen) => stripVTControlCharacters(screen).replace(/\s+$/gm, "");
      let raw;
      for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
        raw = await manager.styledScreen("=screen:0.0");
        if (text(raw) === text(current)) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await manager.tmux(["kill-session", "-t", "=screen"]);
      const readings = (screen) => [
        inspectChatComposer(cli, screen, pane),
        nativePromptState(cli, { raw: screen, pane }),
        parseSessionActivity(cli, screen),
        currentModel(cli, screen),
      ];
      assert.deepEqual(readings(raw), readings(current), key);
    }
  }
});
