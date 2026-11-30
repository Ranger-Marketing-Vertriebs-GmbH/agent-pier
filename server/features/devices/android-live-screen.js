import { OWNER_KEYS, ownerInput } from "./device-owner-input.js";
import { DeviceVideo } from "./device-video-stream.js";

/*
 * How the owner's live view (device-live-view.js) reads the screen of an Android
 * device, an emulator or a phone: a picture is `adb exec-out screencap -p`, read on
 * the device's queue as the owner without counting as use, as PNG (nothing in
 * AgentPier converts images, and `screencap` writes no other format); the video is
 * scrcpy's (device-video-stream.js). iOS has its own (ios/ios-live-screen.js);
 * `screenFor` in device-live-view.js picks one by the device's platform.
 */
const owner = Object.freeze({ kind: "owner" });
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const capture = Object.freeze(["exec-out", "screencap", "-p"]);

export const androidScreen = Object.freeze({
  platform: "android",
  /** The keys the owner may press (device-owner-input.js). */
  keys: OWNER_KEYS,
  /**
   * One picture of the screen of `stream`'s device: `{ image, width, height,
   * mimeType }`, or null when the device answered no PNG. Throws what the device
   * service throws (the device stopped, did not answer).
   */
  async picture(stream) {
    const { devices, frameBytes, captureTimeoutMs } = stream.live;
    const answer = await devices.adb(stream.id, [...capture], {
      caller: owner,
      start: false,
      use: false,
      encoding: "buffer",
      maxBytes: frameBytes,
      timeoutMs: captureTimeoutMs,
    });
    const image = answer.stdout;
    if (
      answer.code !== 0 ||
      answer.truncated ||
      !Buffer.isBuffer(image) ||
      image.length < 24 ||
      !image.subarray(0, 8).equals(png)
    )
      return null;
    // The IHDR chunk comes first: width and height at bytes 16 and 20.
    return {
      image,
      width: image.readUInt32BE(16),
      height: image.readUInt32BE(20),
      mimeType: "image/png",
    };
  },
  /** The video of `stream` (DeviceVideo's interface, which iOS keeps). */
  video: (stream) => new DeviceVideo(stream),
  /** The owner's `command` checked on a screen of `screen` (device-owner-input.js). */
  input: (command, screen) => ownerInput(command, screen),
});
