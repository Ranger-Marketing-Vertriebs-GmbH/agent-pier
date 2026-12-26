import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WdaRunners } from "../../server/features/device-bridges/client/ios/wda-runner.js";

// WdaRunners (client/ios/wda-runner.js) against an in-process stand-in for simctl
// and WDA: each "runner" is a sleeping child process of this test, its WDA an
// HTTP server here, and `ps` and the port listing name them as the Mac would.
const APP = "WebDriverAgentRunner-Runner.app";
const appPath = (udid) =>
  `/Sim/${udid}/data/Containers/Bundle/Application/1/${APP}/WebDriverAgentRunner-Runner`;
const UDID_A = "AAAAAAAA-0000-4000-8000-000000000001";
const UDID_B = "BBBBBBBB-0000-4000-8000-000000000002";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function wdaServer(state, udid) {
  return http.createServer(async (request, response) => {
    const chunks = [];
    await new Promise((resolve) => {
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", resolve);
    });
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    const route = request.url.replace(/\/session\/[^/]+/, "/session/:id");
    state.log.push({ udid, method: request.method, route, body });
    // Only a delay this test set for the route, never one the object inherits.
    const delay = Object.hasOwn(state.delays, route) ? state.delays[route] : null;
    if (typeof delay === "function") await sleep(delay(body));
    else if (typeof delay === "number") await sleep(delay);
    const answer = (value, extra = {}) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ value, sessionId: "S", ...extra }));
    };
    if (Object.hasOwn(state.answers, route)) return response.end(state.answers[route]);
    switch (route) {
      case "/status":
        return answer({ ready: true, udid });
      case "/session":
        return answer({ sessionId: "S" });
      case "/wda/screen":
        return answer({ scale: 3, screenSize: state.screen });
      case "/wda/locked":
        return answer(state.locked);
      case "/wda/lock":
        state.locked = true;
        return answer(null);
      case "/wda/unlock":
        state.locked = false;
        return answer(null);
      case "/source?format=json":
        return answer({ type: "Application", udid });
      default:
        return answer(null);
    }
  });
}

// A range of loopback ports for one fake Mac, at a random place so that test
// files running beside this one rarely meet. A test holds up to four ports (two
// simulators) and a fake WDA keeps a port of an ended start until the test ends,
// so the range is never the last few ports before its end: a start that finds
// fewer than two free ones answers DEVICE_PORTS_BUSY.
const PORT_RANGE = 40;
const portRange = () => {
  const first = 39200 + Math.floor(Math.random() * 380) * 2;
  return [first, first + PORT_RANGE - 1];
};

async function fakeMac(t, more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wda-runners-"));
  const state = {
    log: [],
    delays: {},
    answers: {},
    locked: false,
    screen: { width: 402, height: 874 },
    launches: [],
    terminated: [],
    // What `simctl launch` prints; null leaves out the pid.
    printPid: true,
    // A process that answers on the port instead of the launched runner.
    impostor: false,
    listenDelayMs: 0,
    children: new Map(),
    servers: [],
    foreign: [],
  };
  t.after(() => {
    state.closed = true;
    for (const child of state.children.values()) child.kill("SIGKILL");
    for (const pid of state.foreign) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    for (const server of state.servers) {
      server.closeAllConnections();
      server.close();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const listening = new Map();
  const simctl = {
    env: {},
    async run(args, options) {
      if (args[0] === "install") {
        await sleep(20);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "terminate") {
        state.terminated.push(args[1]);
        return { code: 0, stdout: "", stderr: "" };
      }
      const udid = args[2];
      const port = Number(options.env.SIMCTL_CHILD_USE_PORT);
      assert.equal(options.env.SIMCTL_CHILD_USE_IP, "127.0.0.1");
      const child = spawn("sleep", ["120"]);
      state.children.set(child.pid, child);
      state.launches.push({ udid, port, pid: child.pid });
      setTimeout(() => {
        if (state.closed) return;
        const server = wdaServer(state, udid);
        server.listen(port, "127.0.0.1");
        state.servers.push(server);
        listening.set(port, state.impostor ? process.pid : child.pid);
      }, state.listenDelayMs);
      return {
        code: 0,
        stdout: state.printPid ? `bundle: ${child.pid}\n` : "bundle\n",
        stderr: "",
      };
    },
  };
  const argsOf = (pid) => {
    if (state.foreign.includes(pid)) return appPath(state.foreignUdid);
    const launch = state.launches.find((entry) => entry.pid === pid);
    return launch ? appPath(launch.udid) : "/bin/other";
  };
  const runners = new WdaRunners({
    setup: {
      state: () => "ready",
      ensure: async () => ({ app: `/cache/${APP}` }),
      runnerStarted() {},
      runnerFailed() {},
    },
    simctl,
    tracker: { refresh: async () => {}, get: () => ({ state: "booted" }) },
    home: { config: path.join(dir, "config.json"), cache: path.join(dir, "cache") },
    ports: more.ports ?? portRange(),
    startMs: 3000,
    callMs: 400,
    ps: (pid) => {
      if (!alive(pid)) throw new Error("no such process");
      return argsOf(pid);
    },
    processes: () =>
      [...state.children.keys(), ...state.foreign]
        .filter(alive)
        .map((pid) => ({ pid, args: argsOf(pid) })),
    listeners: (port) =>
      listening.has(port)
        ? [{ pid: listening.get(port), address: "127.0.0.1", port }]
        : [],
    ...more,
  });
  t.after(() => runners.endAll());
  return { runners, state };
}

test("a second call while the runner starts waits for it instead of ending it", async (t) => {
  const { runners, state } = await fakeMac(t);
  state.listenDelayMs = 600;
  const first = runners.runner(UDID_A);
  await sleep(300);
  const second = runners.runner(UDID_A);
  const [one, two] = await Promise.all([first, second]);
  assert.equal(one, two);
  assert.equal(state.launches.length, 1);
  assert.ok(alive(one.pid));
});

test("a runner still starting after the wait answers starting, and its start serves the next call", async (t) => {
  const { runners, state } = await fakeMac(t, { startWaitMs: 200 });
  state.listenDelayMs = 700;
  await assert.rejects(
    runners.use(UDID_A, (runner) => runner.screen()),
    (error) => {
      assert.equal(error.code, "DEVICE_SIMULATOR_DRIVER_NOT_READY");
      assert.equal(error.detail, "starting");
      return true;
    },
  );
  await sleep(1000);
  const screen = await runners.use(UDID_A, (runner) => runner.screen());
  assert.equal(screen.scale, 3);
  assert.equal(state.launches.length, 1);
});

test("two simulators starting at once get their own ports and are driven as themselves", async (t) => {
  const { runners, state } = await fakeMac(t);
  state.listenDelayMs = 200;
  const [a, b] = await Promise.all([runners.runner(UDID_A), runners.runner(UDID_B)]);
  assert.equal(new Set([a.port, a.mjpegPort, b.port, b.mjpegPort]).size, 4);
  await runners.use(UDID_B, (runner) => runner.tap({ x: 3, y: 3 }));
  const taps = state.log.filter((entry) => entry.route === "/session/:id/actions");
  assert.deepEqual(
    taps.map((entry) => entry.udid),
    [UDID_B],
  );
});

test("a WDA on the port that is not the launched process is not taken", async (t) => {
  const { runners, state } = await fakeMac(t);
  state.impostor = true;
  await assert.rejects(runners.runner(UDID_A), (error) => {
    assert.equal(error.code, "DEVICE_SIMULATOR_DRIVER_NOT_READY");
    return true;
  });
  // Both attempts were ended.
  await sleep(50);
  assert.equal(state.launches.length, 2);
  assert.ok(state.launches.every((launch) => !alive(launch.pid)));
});

test("long text goes to /wda/keys in parts of at most 200 characters", async (t) => {
  const { runners, state } = await fakeMac(t);
  // WDA answers once it typed, about 1 ms per character here.
  state.delays["/session/:id/wda/keys"] = (body) => body.value.join("").length;
  const text = `${"ä".repeat(450)}👋${"x".repeat(100)}`;
  await runners.use(UDID_A, (runner) => runner.type(text));
  const parts = state.log
    .filter((entry) => entry.route === "/session/:id/wda/keys")
    .map((entry) => entry.body.value.join(""));
  assert.ok(parts.every((part) => [...part].length <= 200));
  assert.equal(parts.join(""), text);
  assert.ok(parts.length >= 3);
});

test("a WDA call that times out is WDA's error and leaves the runner running", async (t) => {
  const { runners, state } = await fakeMac(t);
  const runner = await runners.runner(UDID_A);
  state.delays["/source?format=json"] = 1000;
  await assert.rejects(
    runners.use(UDID_A, (current) => current.source()),
    (error) => {
      assert.equal(error.code, "DEVICE_SIMULATOR_DRIVER_FAILED");
      assert.equal(error.detail, "timeout");
      return true;
    },
  );
  assert.ok(alive(runner.pid));
  delete state.delays["/source?format=json"];
  assert.equal(await runners.runner(UDID_A), runner);
});

test("source passes WDA's answer through and refuses one without a value", async (t) => {
  const { runners, state } = await fakeMac(t);
  const text = await runners.use(UDID_A, (runner) => runner.source());
  assert.deepEqual(JSON.parse(text).value, { type: "Application", udid: UDID_A });
  state.answers["/source?format=json"] = JSON.stringify({ sessionId: "S" });
  await assert.rejects(
    runners.use(UDID_A, (runner) => runner.source()),
    (error) => error.code === "DEVICE_SIMULATOR_DRIVER_FAILED",
  );
});

test("endAll during a start ends what was launched", async (t) => {
  const { runners, state } = await fakeMac(t);
  state.listenDelayMs = 800;
  const starting = runners.runner(UDID_A);
  starting.catch(() => {});
  await sleep(300);
  runners.endAll();
  await assert.rejects(starting);
  await sleep(50);
  assert.equal(state.launches.length, 1);
  assert.ok(!alive(state.launches[0].pid));
});

test("a launch whose pid is not printed is found by the runner's path", async (t) => {
  const { runners, state } = await fakeMac(t);
  state.printPid = false;
  const runner = await runners.runner(UDID_A);
  assert.equal(runner.pid, state.launches[0].pid);
});

test("another WebDriverAgent on the simulator is left alone and refused", async (t) => {
  const { runners, state } = await fakeMac(t);
  const other = spawn("sleep", ["120"]);
  state.foreign.push(other.pid);
  state.foreignUdid = UDID_A;
  await assert.rejects(runners.runner(UDID_A), (error) => {
    assert.equal(error.code, "DEVICE_SIMULATOR_DRIVER_IN_USE");
    return true;
  });
  assert.deepEqual(state.launches, []);
  assert.ok(alive(other.pid));
  // Another simulator is not affected.
  await runners.runner(UDID_B);
});

test("a runner unused for the idle time is ended, one that streams video is not", async (t) => {
  const { runners, state } = await fakeMac(t, { idleMs: 300, idleCheckMs: 50 });
  const a = await runners.runner(UDID_A);
  const b = await runners.runner(UDID_B);
  const streaming = runners.streaming(UDID_B);
  await sleep(600);
  assert.ok(!alive(a.pid));
  assert.ok(alive(b.pid));
  streaming();
  await sleep(600);
  assert.ok(!alive(b.pid));
  assert.equal(state.launches.length, 2);
});

test("the lock state is WDA's, also after the runner was started again", async (t) => {
  const { runners, state } = await fakeMac(t);
  state.locked = true;
  await runners.use(UDID_A, (runner) => runner.tap({ x: 3, y: 3 }));
  const routes = state.log
    .filter((entry) => entry.method === "POST")
    .map((entry) => entry.route);
  assert.deepEqual(routes.slice(-2), ["/wda/unlock", "/session/:id/actions"]);
  assert.equal(state.locked, false);
});

test("the screen size is read again at each ios.ui.screen", async (t) => {
  const { runners, state } = await fakeMac(t);
  assert.deepEqual(await runners.use(UDID_A, (runner) => runner.screen()), {
    width: 1206,
    height: 2622,
    scale: 3,
  });
  // Turned to landscape.
  state.screen = { width: 874, height: 402 };
  assert.deepEqual(await runners.use(UDID_A, (runner) => runner.screen()), {
    width: 2622,
    height: 1206,
    scale: 3,
  });
});
