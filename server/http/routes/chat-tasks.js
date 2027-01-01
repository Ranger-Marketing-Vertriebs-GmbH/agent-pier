import { Router } from "express";

/**
 * What a session's task sheet reads and does (transcripts, shell output, stopping), and
 * stopping the answer itself: `{ turn }` names the one the chat showed.
 */
export function chatTaskRoutes(services) {
  const { taskReads: reads, taskControl: control, answerControl } = services;
  const router = Router();
  router.get("/sessions/:id/tasks/:taskId/transcript", async (req, res) =>
    res
      .set("Cache-Control", "no-store")
      .json(await reads.transcript(req.params.id, req.params.taskId)),
  );
  router.get("/sessions/:id/tasks/:taskId/output", async (req, res) =>
    res
      .set("Cache-Control", "no-store")
      .json(await reads.output(req.params.id, req.params.taskId)),
  );
  router.post("/sessions/:id/tasks/:taskId/stop", async (req, res) =>
    res
      .set("Cache-Control", "no-store")
      .json(await control.stop(req.params.id, req.params.taskId)),
  );
  router.post("/sessions/:id/answer/stop", async (req, res) =>
    res
      .set("Cache-Control", "no-store")
      .json(await answerControl.stop(req.params.id, req.body?.turn)),
  );
  return router;
}
