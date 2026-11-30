import { deviceError } from "../../server/features/devices/device-source.js";
import { memoryDeviceSource } from "./memory-device-source.js";

/**
 * The simulators of a Mac in memory (memoryDeviceSource with `kind: "simulator"`)
 * that also take the typed iOS operations of device-source.js:
 *
 * - `ios(record, op, args, options)` and `iosStream(record, op, args, options)`
 *   log `["ios" | "iosStream", id, op, args]` and resolve what `answers[op]` is:
 *   a function `(args, options, record)` or a value (`{}` without one)
 * - `gates.ios`: `(record, op, args, options) => promise` that an operation awaits
 *   first; `options.signal` is the call's, which a test's gate may listen to
 * - `ops(name)`: the operations of that kind so far, `[op, args]`
 * - `exec` refuses DEVICE_NOT_SUPPORTED (after logging it), as the simulator
 *   source does: a simulator has no adb
 *
 * `answers` may be changed later (`source.answers.screenshot = ...`). `kind:
 * "phone"` makes it a source of iPhones (memory-iphone-source.js).
 */
export function memoryIosSource({ answers = {}, kind = "simulator" } = {}) {
  const source = memoryDeviceSource({ counted: false, kind });
  source.answers = { ...answers };
  const operation = (name) =>
    async function (record, op, args = {}, options = {}) {
      source.log.push([name, record.id, op, args]);
      await source.gates.ios?.(record, op, args, options);
      const answer = source.answers[op];
      return typeof answer === "function"
        ? answer(args, options, record)
        : (answer ?? {});
    };
  source.exec = async (record, args) => {
    source.log.push(["exec", record.id, args.join(" ")]);
    throw deviceError("DEVICE_NOT_SUPPORTED", { action: "exec-ios" });
  };
  source.ios = operation("ios");
  source.iosStream = operation("iosStream");
  source.ops = (name = "ios") =>
    source.log.filter(([call]) => call === name).map(([, , op, args]) => [op, args]);
  return source;
}
