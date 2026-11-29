import { refusal } from "../device-registry.js";

/*
 * The actions of device-actions.js on an iOS device (a simulator of a paired Mac),
 * where they differ from Android's: `handlerFor` picks one of these for a device
 * whose platform is "ios" and falls back to the shared handler otherwise. The
 * lifecycle (list, create, start, stop, reset, delete) and request_takeover are
 * the same on every platform and never have one here.
 *
 * An action without a handler here refuses on an iOS device (DEVICE_NOT_SUPPORTED,
 * action "<name>-ios"; device-actions.js `handlerFor`): an Android handler never
 * runs adb on a simulator. The simulator source's `exec` refuses the same way, as a
 * second guard.
 *
 * An iOS handler reaches the device through `call.ios(id, op, args, options)` and
 * `call.iosStream(id, op, args, options)`: typed operations of the bridge, on the
 * device's queue (DeviceService#call), never a free command line.
 *
 *   shell   { device, command }  refused: iOS has no shell (DEVICE_NOT_SUPPORTED,
 *                                 action "shell-ios"); nothing reaches the Mac
 */
export const iosActions = Object.freeze({
  async shell(input, call) {
    // A device the caller may not use is refused as on Android.
    call.device(input.device);
    throw refusal("DEVICE_NOT_SUPPORTED", 409, { action: "shell-ios" });
  },
});
