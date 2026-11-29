import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

/*
 * The simulators this bridge created for AgentPier, by udid, in
 * `<config folder>/ios/created.json` (`{ udids: [...] }`, the owner's only).
 *
 * It is the bridge's own word on what it may erase and delete: whatever the server
 * asks, a simulator not in this list is the owner's and is never erased or
 * deleted (DEVICE_SIMULATOR_NOT_OWNED, ios-channels.js). A udid is written here
 * before the create is answered, so a bridge that ends in between still knows the
 * simulator is its own. Unpairing keeps the simulators and this list: deleting
 * cannot be undone, and the owner deletes them in Xcode if they want to.
 *
 * The file is read once, at the start; afterwards the list in memory is the record,
 * so what another program of the owner's user (a simulator app) writes to the file
 * while the bridge runs counts for nothing and is overwritten at the next change.
 * Such a program could still edit it while the bridge is stopped: that residual
 * risk is why apps need the owner's consent on the Mac (ios.js).
 */
export const iosHome = (home) => path.join(path.dirname(home.config), "ios");

export class CreatedSimulators {
  #udids;

  constructor(file) {
    this.file = file;
    this.#udids = new Set(read(file));
  }

  has(udid) {
    return this.#udids.has(udid);
  }

  list() {
    return [...this.#udids];
  }

  add(udid) {
    if (this.#udids.has(udid)) return;
    this.#udids.add(udid);
    this.#write();
  }

  remove(udid) {
    if (this.#udids.delete(udid)) this.#write();
  }

  #write() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${randomBytes(4).toString("hex")}`;
    const out = fs.openSync(temp, "wx", 0o600);
    try {
      fs.writeSync(out, `${JSON.stringify({ udids: this.list() }, null, 2)}\n`);
      fs.fsyncSync(out);
    } finally {
      fs.closeSync(out);
    }
    fs.renameSync(temp, this.file);
  }
}

function read(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(value?.udids)
      ? value.udids.filter((udid) => typeof udid === "string")
      : [];
  } catch {
    return [];
  }
}
