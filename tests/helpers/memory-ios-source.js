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
 *
 * `answers` may be changed later (`source.answers.screenshot = ...`).
 */
export function memoryIosSource({ answers = {} } = {}) {
  const source = memoryDeviceSource({ counted: false, kind: "simulator" });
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
  source.ios = operation("ios");
  source.iosStream = operation("iosStream");
  source.ops = (name = "ios") =>
    source.log.filter(([call]) => call === name).map(([, , op, args]) => [op, args]);
  return source;
}
