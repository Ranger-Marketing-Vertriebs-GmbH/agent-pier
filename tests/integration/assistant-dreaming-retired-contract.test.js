import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readJSON, writePrivate } from "../../server/lib/storage.js";
import { contractTimeout } from "../helpers/contract-timeout.js";
import {
  dreamingOn,
  installed,
  nativeFixture,
  snapshot,
} from "../helpers/assistant-dreaming-fixture.js";

// OpenClaw's side only: the pinned OpenClaw no longer dreams itself (upstream removed it
// in 2026.12.21), AgentPier does (assistant-dream-contract.test.js). What an
// install that dreamed on 2026.12.18 keeps after the update, and that AgentPier's start
// neither compiles the section nor trips over an earlier one. The sweep itself is
// pinned on the rollback target (assistant-dreaming-rollback-cross-version.test.js).
const kept = {
  "MEMORY.md": "# Memory\n\nThe orchids get water on Sundays.\n",
  "DREAMS.md": "# Dream Diary\n\nA night among orchids.\n",
  "memory/2026-12-30.md": "- Repotted the orchids.\n",
  "memory/dreaming/light/2026-12-30.md": "# Light Sleep\n\n- Orchids.\n",
};
const machine = {
  "memory/.dreams/session-corpus/2026-12-30.txt": "[chat#L1] User: orchids\n",
  "memory/.dreams/events.jsonl": '{"type":"memory.dream.completed"}\n',
};

test(
  "pinned runtime: OpenClaw has no dreaming job, and an earlier sweep's notes stay",
  { skip: !installed, timeout: contractTimeout(300000) },
  async (t) => {
    const f = await nativeFixture(t);
    const orchid = await f.create(
      "Orchid",
      { memory: true, reminders: false },
      "orchid-model",
    );
    const chat = await f.turn(orchid, "I water the orchids every Sunday.");
    assert.deepEqual(await f.dreamingJobs(), []);

    // What a dreaming 2026.12.18 left: its files, and the section in openclaw.json.
    await f.runtime.stop();
    for (const [name, content] of Object.entries({ ...kept, ...machine })) {
      const file = path.join(f.workspace(orchid), name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    const config = readJSON(f.runtime.paths.config);
    config.plugins.entries["memory-core"] = {
      enabled: true,
      config: { dreaming: dreamingOn },
    };
    writePrivate(f.runtime.paths.config, config);
    await f.runtime.start();
    await f.restore();

    const memoryCore = (await f.effective()).plugins.entries["memory-core"];
    assert.equal(memoryCore.enabled, true);
    assert.equal(memoryCore.config?.dreaming, undefined);
    assert.ok(!fs.readFileSync(f.runtime.paths.config, "utf8").includes('"dreaming"'));
    assert.deepEqual(await f.dreamingJobs(), []);
    const calls = f.model.requests.length;
    await f.settle();
    assert.equal(f.model.requests.length, calls, "nothing runs on its own");
    const files = snapshot(f.workspace(orchid));
    for (const [name, content] of Object.entries(kept))
      assert.equal(files[name], content, name);
    // A start alone leaves the working data; the update's Doctor deletes it
    // (assistant-runtime-cross-version.test.js).
    for (const [name, content] of Object.entries(machine))
      assert.equal(files[name], content, name);

    // A deleted chat's sessions are still forgotten (dreaming-backups.js).
    const { sessionId } = (await f.sessions(orchid)).find((s) => s.key === chat);
    const forgotten = JSON.parse(
      await f.offline(() =>
        f.cli([
          ...["memory", "forget", "--agent", orchid.runtimeAgentId],
          ...["--session", sessionId, "--json"],
        ]),
      ),
    );
    assert.deepEqual(forgotten.sessionIds, [sessionId]);
    assert.deepEqual(forgotten.refusals, []);
  },
);
