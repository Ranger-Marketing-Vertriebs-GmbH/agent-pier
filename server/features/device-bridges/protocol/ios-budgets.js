/*
 * How long a device bridge may take to answer each simulator request (`ios.*`,
 * client/ios/ios-channels.js), shared by both sides. The bridge answers every
 * request within its budget, with DEVICE_BRIDGE_TIMEOUT when its work is not done
 * by then (what it began may still end later, as a simctl call it cannot take
 * back). AgentPier waits for the budget and IOS_ANSWER_MARGIN_MS
 * (devices/simulator-source.js IOS_REQUEST_MS), so it never gives up on an answer
 * that is still to come.
 *
 * A lifecycle budget covers the simctl calls it is made of, each with its own
 * limit (client/ios/simulator-ops.js OP_TIMEOUTS), a list read before and after
 * (30 s each); tests/unit/ios-budgets.test.js pins that. The screen's requests
 * may start the simulator's WebDriverAgent runner first: one that is not up within
 * client/ios/wda-runner.js START_WAIT_MS answers DEVICE_SIMULATOR_DRIVER_NOT_READY
 * "starting", and its start goes on and serves a later request.
 */
const RUNNER_MS = 90_000;
export const IOS_REQUEST_BUDGET_MS = Object.freeze({
  create: 90_000,
  boot: 360_000,
  shutdown: 120_000,
  erase: 270_000,
  delete: 180_000,
  launch: 120_000,
  terminate: 90_000,
  openurl: 90_000,
  apps: 90_000,
  install: 360_000,
  push: 90_000,
  prepare: 10_000,
  // The owner's simulator apps switch: one config write.
  settings: 10_000,
  "ui.screen": RUNNER_MS,
  "ui.tap": RUNNER_MS,
  "ui.swipe": RUNNER_MS,
  "ui.type": RUNNER_MS,
  "ui.key": RUNNER_MS,
});
export const IOS_ANSWER_MARGIN_MS = 15_000;
