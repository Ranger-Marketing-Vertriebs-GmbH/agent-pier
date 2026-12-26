import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bridgeHome,
  readConfig,
  writeConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { startIos } from "../../server/features/device-bridges/client/ios/ios.js";
import { iosRouter } from "../../server/features/device-bridges/client/ios/ios-router.js";
import { startIphones } from "../../server/features/device-bridges/client/ios/iphones.js";
import { muxPair } from "../helpers/device-bridge-link.js";
import { IPHONE_UDID, TEAM, fakeXcode } from "../helpers/fake-xcode.js";
import { until } from "../helpers/live-hub-subscriber.js";

// The iPhones of a bridge on a Mac (client/ios/iphones.js) beside its simulators,
// behind one `ios.*` table (client/ios/ios-router.js), driven by AgentPier's side
// of a mux pair. The fake Xcode answers devicectl with the captured JSON of a real
// iPhone (tests/fixtures/fake-devicectl.mjs); no real phone is reached.
const timeout = 60_000;
const FREE = { id: "FREE000001", name: "Test Person (Personal Team)", free: true };
const OTHER = "00008150-001234560A38801C";
const codeOf = (code) => (error) => error.code === code;

async function bridgeMac(t, { iphones = [], teams = [TEAM], team = TEAM.id } = {}) {
  const fake = fakeXcode(t, { iphones, teams });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iphone-bridge-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, ...fake.env };
  const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own") });
  writeConfig(home, {
    url: "http://127.0.0.1:1",
    name: "Mac",
    ...(team && { iosTeam: team }),
  });
  const logs = [];
  const log = (line) => logs.push(line);
  const ios = await startIos({ home, env, platform: "darwin", pollMs: 60_000, log });
  // The UI driver's source never comes from the network here.
  const fetch = async () => new Response("no network in tests", { status: 404 });
  const phones = await startIphones({
    home,
    env,
    platform: "darwin",
    pollMs: 200,
    fetch,
    log,
  });
  const router = iosRouter({ simulators: ios, iphones: phones });
  const lists = [];
  const told = [];
  const { server, client } = muxPair({
    onOpen: (channel, message) => router.open(channel, message),
  });
  for (const [type, handler] of Object.entries(router.messages))
    client.onMessage(type, handler);
  server.onMessage("iphones", (message) => lists.push(message.list));
  server.onMessage("capabilities", (message) => {
    if (message.capabilities["ios-device"]) told.push(message.capabilities["ios-device"]);
  });
  let end;
  const ended = new Promise((resolve) => (end = resolve));
  await ios.welcomed({ mux: client, ended });
  await phones.welcomed({ mux: client, ended });
  t.after(async () => {
    end();
    await ios.stop();
    await phones.stop();
    server.close();
    client.close();
  });
  const ask = (type, fields) =>
    server.request({ t: type, ...fields }, { timeoutMs: 15_000 });
  return { fake, home, phones, lists, told, ask, logs, server };
}

test(
  "a Mac with Xcode and a paid team reports ios-device and the iPhones it finds",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { iphones: [{ udid: IPHONE_UDID }] });
    assert.deepEqual(mac.phones.capabilities(), {
      "ios-device": {
        xcode: { version: "26.6", build: "17F113" },
        devicectl: "518.33",
        teams: [TEAM],
        team: TEAM,
        wda: { version: "16.15.3", state: "absent", problem: null },
        problem: null,
      },
    });
    await until(() => mac.lists.length > 0, 5000);
    assert.deepEqual(mac.lists[0], [
      {
        udid: IPHONE_UDID,
        name: "Test iPhone",
        model: "iPhone 17 Pro Max",
        os: "27.2.1",
        transport: "usb",
        state: "ready",
      },
    ]);
    // devicectl ran on the chosen Xcode, with the global flags and no child variable.
    const calls = mac.fake.calls().filter((call) => call.argv[0] === "devicectl");
    assert.ok(calls.every((call) => call.developerDir === mac.fake.env.DEVELOPER_DIR));
    assert.ok(calls.every((call) => call.childEnv.length === 0));
    // A second phone plugged in, the first unplugged: within a poll each.
    mac.fake.iphone({ udid: OTHER, developerMode: false });
    await until(() => mac.lists.at(-1)?.length === 2, 5000);
    assert.equal(mac.lists.at(-1)[1].state, "developer-mode-off");
    mac.fake.unplug(IPHONE_UDID);
    // Phones plugged in now come first.
    await until(() => mac.lists.at(-1)?.[1]?.udid === IPHONE_UDID, 5000);
    assert.equal(mac.lists.at(-1)[1].state, "disconnected");
    // No phone's name and no team name reaches the log.
    assert.ok(
      mac.logs.every((line) => !/Test iPhone|Test Person/.test(line)),
      mac.logs,
    );
  },
);

test(
  "a network phone whose tunnel is down is woken once and offered ready",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, {
      iphones: [
        {
          udid: IPHONE_UDID,
          transport: "localNetwork",
          tunnel: "disconnected",
          ddi: false,
        },
      ],
    });
    await until(() => mac.lists.at(-1)?.[0]?.state === "ready", 5000);
    assert.equal(mac.lists.at(-1)[0].transport, "network");
    assert.deepEqual(
      mac.fake.devicectlCalls().filter((call) => call[0] === "device"),
      [["device", "info", "ddiServices", "-d", IPHONE_UDID]],
    );
    assert.equal(mac.fake.iphones()[0].tunnel, "connected");
  },
);

test(
  "the capability names the team step: no account, a free team only, none chosen, devicectl failing",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { teams: [], team: null });
    const problem = () => mac.phones.capabilities()["ios-device"].problem;
    assert.equal(problem(), "XCODE_NO_ACCOUNT");
    // Only a free team: still no account that can sign, and nothing is offered.
    mac.fake.setTeams([FREE]);
    await mac.ask("ios.settings", { team: null });
    assert.equal(problem(), "XCODE_NO_ACCOUNT");
    assert.deepEqual(mac.phones.capabilities()["ios-device"].teams, []);
    // A free team set in the config by hand: TEAM_FREE.
    writeConfig(mac.home, { ...readConfig(mac.home), iosTeam: FREE.id });
    assert.equal(problem(), "TEAM_FREE");
    mac.fake.setTeams([FREE, TEAM]);
    await assert.rejects(mac.ask("ios.settings", { team: FREE.id }));
    writeConfig(mac.home, { url: "http://127.0.0.1:1", name: "Mac" });
    assert.deepEqual(await mac.ask("ios.settings", { team: TEAM.id }), { team: TEAM });
    assert.equal(problem(), null);
    assert.deepEqual(await mac.ask("ios.settings", { team: null }), { team: null });
    assert.equal(problem(), "TEAM_NOT_SET");
    mac.fake.behave({
      devicectl: { fail: { "list devices": { code: 2, description: "broken" } } },
    });
    await until(() => mac.told.at(-1)?.problem === "DEVICECTL_FAILED", 5000);
  },
);

test(
  "a failed read of the teams or one failed devicectl call keeps the capability as it was",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { iphones: [{ udid: IPHONE_UDID }] });
    await until(() => mac.lists.length > 0, 5000);
    const problem = () => mac.phones.capabilities()["ios-device"].problem;
    assert.equal(problem(), null);
    // Xcode's defaults cannot be read for a moment: the teams Xcode listed stay.
    mac.fake.behave({ defaults: { fail: true } });
    await mac.ask("ios.settings", { team: null }).catch(() => {});
    await mac.ask("ios.settings", { team: TEAM.id }).catch(() => {});
    assert.deepEqual(mac.phones.capabilities()["ios-device"].teams, [TEAM]);
    mac.fake.behave({});
    assert.deepEqual(await mac.ask("ios.settings", { team: TEAM.id }), { team: TEAM });
    // One failed list: still fine. Failing on: DEVICECTL_FAILED.
    const calls = () => mac.fake.devicectlCalls().length;
    mac.fake.behave({
      devicectl: { fail: { "list devices": { code: 2, description: "broken" } } },
    });
    const before = calls();
    await until(() => calls() === before + 1, 5000);
    assert.equal(problem(), null);
    await until(() => mac.told.at(-1)?.problem === "DEVICECTL_FAILED", 5000);
  },
);

test(
  "ios.settings team with an id Xcode does not list answers DEVICE_BRIDGE_TEAM_UNKNOWN and keeps the config",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    for (const team of ["ZZZZZ99999", "not-a-team", ""])
      await assert.rejects(
        mac.ask("ios.settings", { team }),
        codeOf("DEVICE_BRIDGE_TEAM_UNKNOWN"),
      );
    assert.equal(readConfig(mac.home).iosTeam, TEAM.id);
    // With both fields and a team refused, the apps switch is applied anyway and
    // the refusal reported beside it.
    assert.deepEqual(await mac.ask("ios.settings", { team: "ZZZZZ99999", apps: false }), {
      apps: false,
      refused: { team: "DEVICE_BRIDGE_TEAM_UNKNOWN" },
    });
    assert.equal(readConfig(mac.home).simulatorApps, false);
    assert.equal(readConfig(mac.home).iosTeam, TEAM.id);
    // Both, accepted.
    assert.deepEqual(await mac.ask("ios.settings", { team: TEAM.id, apps: true }), {
      team: TEAM,
      apps: true,
    });
    // A message with neither field is refused.
    await assert.rejects(
      mac.ask("ios.settings", {}),
      codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
    );
  },
);

test(
  "a team set on the Mac by hand reaches AgentPier within a poll",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { team: null });
    assert.equal(mac.phones.capabilities()["ios-device"].problem, "TEAM_NOT_SET");
    writeConfig(mac.home, { ...readConfig(mac.home), iosTeam: TEAM.id });
    await until(() => mac.told.at(-1)?.team?.id === TEAM.id, 5000);
    assert.equal(mac.told.at(-1).problem, null);
  },
);

test(
  "ios.erase with an iPhone UDID answers DEVICE_NOT_SUPPORTED and runs no devicectl",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { iphones: [{ udid: IPHONE_UDID }] });
    // The tracker lists the phones every 200 ms beside this test, so the number of
    // devicectl calls grows by itself: what counts is that nothing but that
    // listing ran, and nothing that names the phone.
    const beyondThePoll = () =>
      mac.fake.devicectlCalls().filter((argv) => argv.join(" ") !== "list devices");
    assert.deepEqual(beyondThePoll(), []);
    for (const type of ["ios.boot", "ios.shutdown", "ios.erase", "ios.delete"])
      await assert.rejects(
        mac.ask(type, { udid: IPHONE_UDID }),
        codeOf("DEVICE_NOT_SUPPORTED"),
        type,
      );
    // The iPhones' UI driver is built only on demand: preparing tells its state
    // (nothing is built here, the fake has no source to fetch).
    assert.deepEqual(
      (await mac.ask("ios.prepare", { target: "iphone" })).wda.version,
      "16.15.3",
    );
    await assert.rejects(
      mac.ask("ios.prepare", { target: "watch" }),
      codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
    );
    assert.deepEqual(beyondThePoll(), []);
    assert.ok(
      mac.fake.devicectlCalls().every((argv) => !argv.includes(IPHONE_UDID)),
      JSON.stringify(mac.fake.devicectlCalls()),
    );
    assert.ok(mac.fake.simctlCalls().every((call) => !call.includes(IPHONE_UDID)));
    // A simulator's UDID still reaches the simulators.
    const sim = mac.fake.simulator({ name: "Sim", state: "Booted" });
    const answer = await mac.ask("ios.apps", { udid: sim });
    assert.ok(Array.isArray(answer.apps));
  },
);

test(
  "off a Mac, or switched off, there is no ios-device capability and nothing runs",
  { timeout },
  async (t) => {
    const fake = fakeXcode(t, { iphones: [{ udid: IPHONE_UDID }], teams: [TEAM] });
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iphone-off-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: dir });
    for (const options of [
      { platform: "linux", env: { ...fake.env } },
      { platform: "darwin", env: { ...fake.env, AGENTPIER_DEVICE_BRIDGE_IOS: "off" } },
      {
        platform: "darwin",
        env: { ...fake.env, AGENTPIER_DEVICE_BRIDGE_XCRUN: "xcrun" },
      },
    ]) {
      const phones = await startIphones({ home, ...options });
      assert.deepEqual(phones.capabilities(), {});
      await assert.rejects(
        phones.setTeam(TEAM.id),
        codeOf("DEVICE_BRIDGE_IOS_UNAVAILABLE"),
      );
      await phones.stop();
    }
    assert.deepEqual(fake.calls(), []);
    // A Mac without Xcode reports it and runs no devicectl.
    fake.xcode(null);
    const phones = await startIphones({
      home,
      platform: "darwin",
      env: { ...fake.env, DEVELOPER_DIR: "" },
      exists: () => false,
      xcodes: () => [],
    });
    assert.equal(phones.capabilities()["ios-device"].problem, "XCODE_MISSING");
    assert.equal(phones.capabilities()["ios-device"].xcode, null);
    assert.deepEqual(fake.devicectlCalls(), []);
    await phones.stop();
  },
);

test(
  "the iPhones' side reuses the Xcode the simulators' side found and does not wait for its first list",
  { timeout },
  async (t) => {
    const fake = fakeXcode(t, { iphones: [{ udid: IPHONE_UDID }], teams: [TEAM] });
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iphone-start-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: dir });
    writeConfig(home, { url: "http://127.0.0.1:1", name: "Mac", iosTeam: TEAM.id });
    const env = { PATH: process.env.PATH, HOME: dir, ...fake.env };
    const ios = await startIos({ home, env, platform: "darwin", pollMs: 60_000 });
    t.after(() => ios.stop());
    const xcodebuilds = () => fake.calls().filter((call) => call.tool === "xcodebuild");
    const before = xcodebuilds().length;
    fake.behave({ devicectl: { delayMs: { "list devices": 3000 } } });
    // A run folder an earlier run left is emptied.
    const runDir = path.join(home.cache, "ios-device-run");
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, "devicectl-old.json"), "{}");
    const phones = await startIphones({
      home,
      env,
      platform: "darwin",
      xcode: ios.xcodeBase(),
    });
    t.after(() => phones.stop());
    // Started before devicectl's first answer (held back 3 s): none was read yet.
    assert.equal(phones.capabilities()["ios-device"].devicectl, null);
    assert.equal(xcodebuilds().length, before);
    assert.ok(!fs.existsSync(path.join(runDir, "devicectl-old.json")));
    const capability = phones.capabilities()["ios-device"];
    assert.deepEqual(capability.xcode, { version: "26.6", build: "17F113" });
    assert.equal(capability.problem, null);
    await until(() => phones.capabilities()["ios-device"].devicectl === "518.33", 8000);
  },
);
