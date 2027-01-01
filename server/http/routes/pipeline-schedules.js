import { Router } from "express";

// The owner's pipeline schedules of a registered project (run-schedules.js). Owner-only
// like every /api route outside /api/me (route-access.js); no MCP tool reaches them.
export function pipelineScheduleRoutes({ pipelineSchedules: schedules }) {
  const router = Router();
  const base = "/pipeline-schedules/:projectId";
  router.get(base, (req, res) => res.json(schedules.view(req.params.projectId)));
  router.post(base, (req, res) =>
    res
      .status(201)
      .json({ schedule: schedules.create(req.params.projectId, req.body ?? {}) }),
  );
  router.put(`${base}/:scheduleId`, async (req, res) => {
    const { projectId, scheduleId } = req.params;
    res.json({ schedule: await schedules.update(projectId, scheduleId, req.body ?? {}) });
  });
  router.delete(`${base}/:scheduleId`, (req, res) => {
    schedules.remove(req.params.projectId, req.params.scheduleId);
    res.sendStatus(204);
  });
  router.post(`${base}/:scheduleId/start`, async (req, res) => {
    const { projectId, scheduleId } = req.params;
    res.status(201).json({ schedule: await schedules.startNow(projectId, scheduleId) });
  });
  return router;
}
