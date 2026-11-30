import { bridgeError } from "../../protocol/frames.js";
import { latestFrameSender, parseMjpeg } from "../../protocol/mjpeg.js";

/*
 * What AgentPier asks of a simulator's screen through WebDriverAgent
 * (wda-runner.js), after ios-channels.js checked it. Coordinates are pixels.
 *
 * Requests:
 *
 *   ios.prepare { retry? }                   -> { wda: { version, state, problem } }
 *       starts fetching the runner and answers at once; `retry` after a failure
 *   ios.ui.screen { udid }                   -> { width, height, scale }
 *   ios.ui.tap { udid, x, y, long? }         -> {}
 *   ios.ui.swipe { udid, from: { x, y }, to: { x, y }, ms }  -> {}
 *   ios.ui.type { udid, text }               -> {}   (as typed, any Unicode, 5,000 at most)
 *   ios.ui.key { udid, key: "homescreen" | "lock" }          -> {}
 *
 * Channel `ios` operations (stream 0 from the bridge):
 *
 *   source { udid, maxBytes? }   WDA's answer `{ value: <tree>, … }` as it sent it,
 *                                then `exit { code: 0 }`
 *   video { udid }               `[u32 BE length][jpeg]` per frame (protocol/mjpeg.js)
 *                                until AgentPier closes the channel; the runner or
 *                                simulator going away closes it with the code
 *
 * Until the runner is fetched every one of them but `ios.prepare` answers
 * DEVICE_SIMULATOR_DRIVER_NOT_READY with the state (`absent`, `downloading`,
 * `failed`) as its detail.
 */
export function wdaOps({ runners, setup }) {
  const use = (udid, work) => runners.use(udid, work);
  return {
    async prepare({ retry }) {
      // Not awaited: fetching takes seconds, the capability tells when it is done.
      setup.ensure({ retry });
      return { wda: setup.capability() };
    },
    "ui.screen": ({ udid }) => use(udid, (runner) => runner.screen()),
    "ui.tap": ({ udid, x, y, long }) => use(udid, (runner) => runner.tap({ x, y, long })),
    "ui.swipe": ({ udid, from, to, ms }) =>
      use(udid, (runner) => runner.swipe({ from, to, ms })),
    "ui.type": ({ udid, text }) => use(udid, (runner) => runner.type(text)),
    "ui.key": ({ udid, key }) => use(udid, (runner) => runner.key(key)),

    async source(channel, { udid, maxBytes }) {
      const tree = await use(udid, (runner) => runner.source());
      if (tree.length > maxBytes) throw bridgeError("DEVICE_FILE_TOO_LARGE");
      const out = channel.stream(0);
      out.on("error", () => {});
      out.end(tree);
      channel.exitWith({ code: 0 }).catch(() => {});
    },

    async video(channel, { udid }) {
      const response = await use(udid, (runner) => runner.video());
      // A runner that streams counts as in use (wda-runner.js ends idle ones).
      const done = runners.streaming(udid);
      response.once("close", done);
      const out = channel.stream(0);
      out.on("error", () => {});
      const sender = latestFrameSender(out);
      const parser = parseMjpeg((frame) => sender.push(frame));
      parser.on("error", () => response.destroy());
      response.pipe(parser);
      channel.closed.then(() => {
        sender.close();
        response.destroy();
      });
      // The broadcaster stopped: the runner or its simulator went away.
      response.once("close", async () => {
        if (channel.done) return;
        runners.end(udid);
        const why = await runners.why(udid);
        if (!channel.done) channel.close(why.code);
      });
    },
  };
}
