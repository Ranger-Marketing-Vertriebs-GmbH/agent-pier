import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SshManagement } from "../../server/features/ssh/ssh-management.js";
import { createSshProjectBinding } from "../../server/features/ssh/ssh-project-scope.js";
import { issueSshCapability } from "../../server/features/ssh/ssh-capability.js";
import { writePrivate } from "../../server/lib/storage.js";

export async function sshManagementFixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-managed-"));
  const dataDir = path.join(root, "data"),
    home = path.join(root, "home");
  fs.mkdirSync(home);
  const management = new SshManagement({ dataDir, home, ...options });
  await management.ready;
  t.after(async () => {
    await management.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  async function session(id, cwd = path.join(root, id)) {
    fs.mkdirSync(cwd, { recursive: true });
    const project = await createSshProjectBinding(cwd);
    const issued = issueSshCapability(dataDir, {
      sessionId: id,
      accountId: "account",
      tool: "codex",
    });
    const capability = {
      sessionId: id,
      generation: issued.generation,
      token: issued.token,
    };
    const record = {
      id,
      cwd,
      accountId: "account",
      tool: "codex",
      status: "running",
      createdAt: "fixture",
      sshTools: { enabled: true, generation: capability.generation, project, home },
    };
    writePrivate(path.join(dataDir, "sessions", `${id}.json`), record);
    return {
      capability,
      record,
      project,
      credentialFile: issued.credentialFile,
      call: (name, args) => management.call(capability, name, args),
    };
  }
  return { root, dataDir, home, management, session };
}
