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
 *   expiresAt, url, command }`: `url` is the AgentPier address the bridge reaches
 *   on the branch the owner's own request came in on, `command` the one-step
 *   install. The code is in this answer only.
 * - `PATCH /devices/bridges/:id` renames a bridge (`{ name }`) and answers its view.
 * - `DELETE /devices/bridges/:id` unpairs it: its link closes with 4003 and its
 *   phones are forgotten; `204`.
 *
 * Refusals answer `{ code, error: code }` as the device routes do
 * (DEVICE_BRIDGE_NOT_FOUND 404, DEVICE_BRIDGE_NAME_INVALID 400).
 */
const record = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value) ? value : {};

export function installCommand(url, code) {
  return `curl -fsSL ${url}/bridge/install.sh | sh -s -- --pair ${code}`;
}

export function deviceBridgesRoutes(services) {
  const bridges = () => services.deviceBridges;
  const router = Router();
  router.get("/devices/bridges", (_req, res) => res.json(bridges().view()));
  router.post(
    "/devices/bridges/pairing",
    answering((req, res) => {
      const url = bridgeOrigin(req.trustBranch, req, services.effectiveConfig());
      const made = bridges().pairing.createCode();
      res.status(201).json({ ...made, url, command: installCommand(url, made.code) });
    }),
  );
  router.patch(
    "/devices/bridges/:id",
    answering((req, res) => {
      res.json(bridges().rename(req.params.id, record(req.body).name));
    }),
  );
  router.delete(
    "/devices/bridges/:id",
    answering((req, res) => {
      bridges().unpair(req.params.id, { by: "owner" });
      res.status(204).end();
    }),
  );
  return router;
}
