import { Router } from "express";
import { answering } from "./devices.js";
import { bridgeOrigin } from "../bridge-endpoint.js";

/**
 * The owner's device bridges (features/device-bridges/, application/
 * device-bridge-wiring.js). Owner only, as every route outside /api/me
 * (route-access.js). The same value as GET reaches the browser over the live topic
 * `devices.bridges`.
 *
 * - `GET /devices/bridges` answers `{ bridges, codes }`.
 * - `POST /devices/bridges/pairing` makes a pairing code and answers `201 { id, code,
 *   expiresAt, expiresInMs, url, command, addresses }` (`expiresInMs`: how long the
 *   code is valid from now by the server's clock, which the dialog counts down from): `addresses` lists every address a bridge
 *   could use now with its one-step install (pairingAddresses), `url` and `command`
 *   are the one to offer first. The code is in this answer only.
 * - `PATCH /devices/bridges/:id` renames a bridge (`{ name }`) and answers its view.
 * - `POST /devices/bridges/:id/update` asks an online bridge to update to the
 *   version AgentPier serves now, idle or not and with its auto-update off too
 *   (`{ force: true }` tries a hash again that failed there), and answers `202` with
 *   its view; the topic follows (updating, then current or failed). Refused with
 *   DEVICE_BRIDGE_OFFLINE, DEVICE_BRIDGE_UP_TO_DATE, DEVICE_BRIDGE_UPDATE_FAILED,
 *   DEVICE_BRIDGE_NOT_BUILT or DEVICE_BRIDGE_UPDATE_UNSUPPORTED (409 each).
 * - `POST /devices/bridges/:id/phones` adds a phone the bridge found (`{ identity,
 *   name? }`, the name defaults to its model) as a device and answers `201` with
 *   its device view; it is offered to nobody until the owner grants it. Refused
 *   with DEVICE_BRIDGE_PHONE_NOT_FOUND (404: not found now, or unauthorized),
 *   DEVICE_BRIDGE_PHONE_ADDED and DEVICE_NAME_TAKEN (409), DEVICE_NAME_INVALID
 *   (400). A phone is forgotten with `DELETE /devices/:id` (routes/devices.js).
 * - `POST /devices/bridges/:id/simulators` adds an iOS Simulator the Mac lists
 *   (`{ udid, name? }`, the name defaults to its name on the Mac) as a device and
 *   answers `201` with its device view: for use only (AgentPier never erases or
 *   deletes it) unless the bridge's own list says it created it, and offered to
 *   nobody until the owner grants it. Refused with
 *   DEVICE_BRIDGE_SIMULATOR_NOT_FOUND (404: not listed now, or the Mac is offline),
 *   DEVICE_BRIDGE_SIMULATOR_ADDED and DEVICE_NAME_TAKEN (409), DEVICE_NAME_INVALID
 *   (400). A simulator AgentPier creates goes through `POST /devices` with
 *   `platform: "ios"` (routes/devices.js).
 * - `POST /devices/bridges/:id/iphones` adds an iPhone plugged into the Mac
 *   (`{ udid, name? }`, the name defaults to its name there) as a device for use
 *   only (AgentPier never erases it or deletes its apps) and answers `201` with its
 *   device view; it is offered to nobody until the owner grants it. Refused with
 *   DEVICE_BRIDGE_IPHONE_NOT_FOUND (404: not listed now, or the Mac is offline),
 *   DEVICE_BRIDGE_IPHONE_NOT_READY (409, with the found `state`, or the Mac's
 *   `reason` when it cannot sign for it), DEVICE_BRIDGE_IPHONE_ADDED and
 *   DEVICE_NAME_TAKEN (409), DEVICE_NAME_INVALID (400). It is forgotten with
 *   `DELETE /devices/:id`, which also removes AgentPier's UI driver from it.
 * - `POST /devices/bridges/:id/ios/prepare` (`{ retry: true }` after a failed
 *   download) asks the Mac to fetch WebDriverAgent, the simulators' UI driver, and
 *   answers `202 { wda: { version, state, problem } }`; the topic follows. Refused
 *   with DEVICE_BRIDGE_OFFLINE or DEVICE_BRIDGE_IOS_UNAVAILABLE (409). With
 *   `target: "iphone"` it asks the Mac to build the iPhones' UI driver again
 *   (DEVICE_BRIDGE_IPHONE_UNAVAILABLE, 409, for a Mac whose hello has no
 *   `ios-device`: nothing is sent); any other target is DEVICE_INPUT_INVALID (400).
 * - `PUT /devices/bridges/:id/ios-team` (`{ team: "<TEAM ID>" | null }`) chooses
 *   the Apple team that signs for the Mac's iPhones (the bridge writes its config,
 *   as `agentpier-device-bridge ios team` does) and answers `{ team: { id, name } |
 *   null }`; the topic follows. Refused with DEVICE_BRIDGE_OFFLINE,
 *   DEVICE_BRIDGE_OUTDATED or DEVICE_BRIDGE_IPHONE_UNAVAILABLE (409, nothing sent
 *   to a Mac whose hello has no `ios-device`), DEVICE_BRIDGE_TEAM_UNKNOWN (409, a
 *   malformed id or one Xcode on the Mac does not list as paid), and
 *   DEVICE_INPUT_INVALID (400) without `team` or with one that is neither a string
 *   nor null.
 * - `PUT /devices/bridges/:id/simulator-apps` (`{ allowed: boolean }`) turns
 *   simulator apps on or off on the Mac (it writes its own config, as
 *   `agentpier-device-bridge ios apps on|off` does; the last change wins) and
 *   answers `{ apps }`; the topic follows. Refused with DEVICE_BRIDGE_OFFLINE or
 *   DEVICE_BRIDGE_IOS_UNAVAILABLE (409), DEVICE_BRIDGE_SIMULATOR_APPS_INVALID (400)
 *   without a boolean.
 * - `DELETE /devices/bridges/:id` unpairs it: its link closes with 4003 and its
 *   phones, simulators and iPhones are forgotten (every simulator stays on the Mac, also
 *   the ones AgentPier created there, which the bridge still knows as its own:
 *   paired again, they are AgentPier's once the owner adds them); a connected Mac
 *   is first asked to remove AgentPier's UI driver from each added iPhone, which
 *   is waited for up to 10 s; `204`.
 *
 * Refusals answer `{ code, error: code }` as the device routes do
 * (DEVICE_BRIDGE_NOT_FOUND 404, DEVICE_BRIDGE_NAME_INVALID 400).
 */
const record = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** The one-step install; plain http over the network needs the client's consent. */
export function installCommand(url, code, { plainHttp = false } = {}) {
  const consent = plainHttp ? " --accept-plain-http" : "";
  return `curl -fsSL ${url}/bridge/install.sh | sh -s -- --pair ${code}${consent}`;
}

/**
 * Every AgentPier address a bridge computer could use right now, as
 * `{ url, via, command }`: the Tailscale Serve origin when one is configured, each
 * network host while network mode is on (plain http), and the loopback address
 * last. `url` and `command` are the one to offer first: the branch the owner's own
 * request came in on (`branch`, req.trustBranch) unless that is loopback, else the
 * first address another computer can reach, else loopback.
 */
export function pairingAddresses(branch, req, config, code) {
  const entry = (url, via) => ({
    url,
    via,
    command: installCommand(url, code, { plainHttp: via === "network" }),
  });
  const addresses = [];
  if (config.remoteUrl)
    addresses.push(entry(bridgeOrigin("tailscale", req, config), "tailscale"));
  if (config.network?.enabled)
    for (const host of config.networkHosts ?? [])
      addresses.push(entry(`http://${host}`, "network"));
  addresses.push(entry(bridgeOrigin("local", req, config), "local"));
  const own = branch === "local" ? null : bridgeOrigin(branch, req, config);
  const first =
    addresses.find((address) => address.url === own) ??
    (own ? entry(own, branch) : null) ??
    addresses.find((address) => address.via !== "local") ??
    addresses.at(-1);
  return { url: first.url, command: first.command, addresses };
}

export function deviceBridgesRoutes(services) {
  const bridges = () => services.deviceBridges;
  const router = Router();
  router.get("/devices/bridges", (_req, res) => res.json(bridges().view()));
  router.post(
    "/devices/bridges/pairing",
    answering((req, res) => {
      const config = services.effectiveConfig();
      const { pairing } = bridges();
      const made = pairing.createCode();
      res.status(201).json({
        ...made,
        expiresInMs: Math.max(0, made.expiresAt - pairing.now()),
        ...pairingAddresses(req.trustBranch, req, config, made.code),
      });
    }),
  );
  router.patch(
    "/devices/bridges/:id",
    answering((req, res) => {
      res.json(bridges().rename(req.params.id, record(req.body).name));
    }),
  );
  router.post(
    "/devices/bridges/:id/update",
    answering((req, res) => {
      const force = record(req.body).force === true;
      res.status(202).json(bridges().requestUpdate(req.params.id, { force }));
    }),
  );
  router.post(
    "/devices/bridges/:id/phones",
    answering(async (req, res) => {
      const { identity, name } = record(req.body);
      res.status(201).json(
        await bridges().addPhone(req.params.id, {
          identity: typeof identity === "string" ? identity : null,
          ...(name !== undefined && { name }),
        }),
      );
    }),
  );
  router.post(
    "/devices/bridges/:id/simulators",
    answering(async (req, res) => {
      const { udid, name } = record(req.body);
      res.status(201).json(
        await bridges().addSimulator(req.params.id, {
          udid: typeof udid === "string" ? udid : null,
          ...(name !== undefined && { name }),
        }),
      );
    }),
  );
  router.post(
    "/devices/bridges/:id/iphones",
    answering(async (req, res) => {
      const { udid, name } = record(req.body);
      res.status(201).json(
        await bridges().addIphone(req.params.id, {
          udid: typeof udid === "string" ? udid : null,
          ...(name !== undefined && { name }),
        }),
      );
    }),
  );
  router.post(
    "/devices/bridges/:id/ios/prepare",
    answering(async (req, res) => {
      const { retry, target = "simulator" } = record(req.body);
      if (!["simulator", "iphone"].includes(target))
        throw Object.assign(Error("DEVICE_INPUT_INVALID"), {
          code: "DEVICE_INPUT_INVALID",
          status: 400,
        });
      res
        .status(202)
        .json(
          await bridges().prepareIos(req.params.id, { retry: retry === true, target }),
        );
    }),
  );
  router.put(
    "/devices/bridges/:id/ios-team",
    answering(async (req, res) => {
      const { team } = record(req.body);
      if (team !== null && typeof team !== "string")
        throw Object.assign(Error("DEVICE_INPUT_INVALID"), {
          code: "DEVICE_INPUT_INVALID",
          status: 400,
        });
      res.json(await bridges().setIosTeam(req.params.id, team));
    }),
  );
  router.put(
    "/devices/bridges/:id/simulator-apps",
    answering(async (req, res) => {
      const { allowed } = record(req.body);
      if (typeof allowed !== "boolean")
        throw Object.assign(Error("DEVICE_BRIDGE_SIMULATOR_APPS_INVALID"), {
          code: "DEVICE_BRIDGE_SIMULATOR_APPS_INVALID",
          status: 400,
        });
      res.json(await bridges().setSimulatorApps(req.params.id, allowed));
    }),
  );
  router.delete(
    "/devices/bridges/:id",
    answering(async (req, res) => {
      await bridges().unpair(req.params.id, { by: "owner" });
      res.status(204).end();
    }),
  );
  return router;
}
