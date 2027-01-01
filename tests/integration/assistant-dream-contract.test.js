import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DreamingBackups } from "../../server/features/assistants/dreaming-backups.js";
import { DreamingService } from "../../server/features/assistants/dreaming-service.js";
import { DreamingSettings } from "../../server/features/assistants/dreaming-settings.js";
import { NativeMemory } from "../../server/features/assistants/native-memory.js";
import { contractTimeout } from "../helpers/contract-timeout.js";
import { installed, nativeFixture } from "../helpers/assistant-dreaming-fixture.js";

// AgentPier's nightly dream of an OpenClaw agent (dreams/agent-dreams.js) on the pinned
// OpenClaw, which no longer dreams itself: a real chat and a day note go in, the agent's
// model answers through the team plugin outside any session, MEMORY.md changes over the
// hash read, the diary has the night, and memory search finds the new fact.
const memory = [
  "# Garden",
  "",
  "Written by hand.",
  "",
  "## Plants",
  "",
  "- Orchids by the window",
  "- Orchids stand at the window",
  "",
  "```",
  "- not an item",
  "```",
  "",
].join("\r\n");
const note = "- The gardener is called zephyrine.\n";

test(
  "pinned runtime: a night consolidates MEMORY.md from a chat and a day note",
  { skip: !installed, timeout: contractTimeout(300000) },
  async (t) => {
    const f = await nativeFixture(t);
    const orchid = await f.create(
      "Orchid",
      { memory: true, reminders: false },
      "orchid-model",
    );
    const dreams = [];
    f.model.reply = (request) => {
      const text = JSON.stringify(request.messages);
      if (!text.includes("nightly memory consolidation"))
        return { text: "I will remember it." };
      dreams.push(request);
      return {
        text: JSON.stringify({
          "MEMORY.md": [
            { text: "Orchids by the window, watered on Sundays", from: ["M2", "M3"] },
            { text: "- The gardener is called zephyrine", under: "H2" },
          ],
          summary: "Merged the orchids and added the gardener.",
        }),
      };
    };
    const key = await f.turn(orchid, "I water the orchids every Sunday.");
    const conversation = f.store.saveConversation({
      assistantId: orchid.id,
      runtimeSessionKey: key,
    });
    f.store.updateConversation(conversation.id, {
      lastActivityAt: new Date().toISOString(),
    });
    const workspace = f.workspace(orchid);
    const noteFile = path.join(workspace, "memory", "2026-12-27.md");
    fs.mkdirSync(path.dirname(noteFile), { recursive: true });
    fs.writeFileSync(noteFile, note);
    fs.writeFileSync(
      path.join(workspace, "DREAMS.md"),
      "# Dream Diary\n\nAn earlier night.\n",
    );

    const settings = new DreamingSettings({ dataDir: f.dataDir });
    t.after(() => settings.close());
    settings.save(
      { enabled: true, hour: new Date().getUTCHours(), timeZone: "UTC" },
      settings.get().revision,
    );
    const assistants = {
      store: f.store,
      runtime: f.runtime,
      config: f.config,
      admit: (fn) => Promise.resolve().then(fn),
      requireReady: () => assert.ok(f.runtime.client.ready),
      changed() {},
    };
    assistants.dreaming = new DreamingService({ settings, assistants });
    const view = (assistants.nativeMemory = new NativeMemory(assistants));
    const { agentDreams } = new DreamingBackups({ settings, assistants });
    const before = await view.read(orchid.id, "MEMORY.md");
    await view.write(orchid.id, {
      name: "MEMORY.md",
      content: memory,
      ...(before.missing ? { expectedMissing: true } : { expectedHash: before.hash }),
    });

    const sessions = await f.sessions(orchid);
    const [entry] = await agentDreams.tick();
    assert.deepEqual(
      [entry.outcome, entry.reason, entry.counts["MEMORY.md"]],
      ["applied", null, { kept: 2, added: 1, merged: 1, replaced: 0, dropped: 0 }],
    );
    assert.equal(
      fs.readFileSync(path.join(workspace, "MEMORY.md"), "utf8"),
      memory.replace(
        "- Orchids by the window\r\n- Orchids stand at the window\r\n",
        "- Orchids by the window, watered on Sundays\r\n" +
          "- The gardener is called zephyrine\r\n",
      ),
    );
    assert.equal(fs.readFileSync(noteFile, "utf8"), note);

    // One call on the agent's own model with the chat, the note and no tools; it opened
    // no session and left none of the chats longer.
    assert.equal(dreams.length, 1);
    assert.equal(dreams[0].model, "orchid-model");
    assert.equal(dreams[0].tools?.length ?? 0, 0);
    const asked = JSON.stringify(dreams[0].messages);
    for (const part of ["every Sunday", "called zephyrine", "[M3] - Orchids stand"])
      assert.ok(asked.includes(part), part);
    assert.deepEqual(
      (await f.sessions(orchid)).map((s) => s.key).sort(),
      sessions.map((s) => s.key).sort(),
    );

    // The night is in the diary, above what OpenClaw once wrote there.
    const diary = await view.read(orchid.id, "DREAMS.md");
    assert.equal(diary.entries.length, 1);
    assert.match(diary.entries[0].summary, /added the gardener/);
    assert.match(diary.content, /An earlier night/);
    // The copy of what was read.
    const copies = path.join(
      f.runtime.paths.root,
      "memory-backups",
      orchid.runtimeAgentId,
    );
    assert.deepEqual(
      fs
        .readdirSync(copies)
        .map((name) => fs.readFileSync(path.join(copies, name), "utf8")),
      [memory],
    );

    // OpenClaw notices the changed file by itself: nothing refreshes its index.
    const found = await f.until(
      async () =>
        (await view.search(orchid.id, "zephyrine")).results.find(
          (r) => r.path === "MEMORY.md",
        ),
      90000,
      "the new fact in memory search",
    );
    assert.match(found.snippet, /The gardener is called zephyrine/);

    // A write over a stale hash is a conflict: the newer file stays.
    const stale = {
      name: "MEMORY.md",
      content: "x",
      expectedHash: before.hash ?? "0".repeat(64),
    };
    await assert.rejects(view.write(orchid.id, stale), { status: 409 });
    assert.deepEqual(await agentDreams.tick(), [], "one dream a night");
  },
);
