import { Router } from "express";
import { replyRestartRequired as restartRequired } from "./restart-required.js";
export function providerConnectionRoutes(services) {
  const { providerConnections, endpointTester } = services;
  const router = Router();
  router.get("/provider-connections", (_request, response) =>
    response.json({ connections: providerConnections.list() }),
  );
  // The model key vault saves keys (vault mode); resolve it per request.
  router.post("/provider-connections", async (request, response) =>
    response
      .status(201)
      .json(
        await (services.modelKeys?.createConnection(request.body) ??
          providerConnections.create(request.body)),
      ),
  );
  router.post("/provider-connections/test", async (request, response) => {
    // A client that disconnects aborts the upstream requests and releases the test lock.
    const controller = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) controller.abort();
    });
    response.json(await endpointTester.test(request.body, controller.signal));
  });
  // Assistants can be switched on or off at runtime, so resolve them per request.
  // Changing a connection an agent uses needs a Gateway restart. A revocation (a
  // deletion, a new or removed key) restarts at once after the owner confirmed it;
  // anything else is saved and the restart left pending (pending-restart.js).
  const change = (request, operation, revokes) =>
    services.assistantProviderSynchronization
      ? services.assistantProviderSynchronization.change(request.params.id, operation, {
          confirmed: request.body?.confirmRestart === true,
          revokes,
        })
      : operation();
  const revokesKey = (body) =>
    body?.removeApiKey === true ||
    (typeof body?.apiKey === "string" && !!body.apiKey.trim());
  const withoutConfirmation = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) return body;
    const { confirmRestart: _confirmRestart, ...rest } = body;
    return rest;
  };
  router.patch("/provider-connections/:id", async (request, response) => {
    let result;
    try {
      // A new or removed key also ends the web search's copy of the old one.
      result = await change(
        request,
        async () => {
          const updated = await (services.modelKeys?.updateConnection(
            request.params.id,
            withoutConfirmation(request.body),
          ) ??
            providerConnections.update(
              request.params.id,
              withoutConfirmation(request.body),
            ));
          if (revokesKey(request.body))
            services.assistantWebSearch?.forgetConnection(request.params.id);
          return updated;
        },
        revokesKey(request.body),
      );
    } catch (error) {
      return restartRequired(response, error);
    }
    response.json(result);
  });
  router.delete("/provider-connections/:id", async (request, response) => {
    try {
      // The web search's copy of the key goes with the connection.
      await change(
        request,
        async () => {
          await (services.modelKeys?.removeConnection(request.params.id) ??
            providerConnections.remove(request.params.id));
          services.assistantWebSearch?.forgetConnection(request.params.id);
        },
        true,
      );
    } catch (error) {
      return restartRequired(response, error);
    }
    response.status(204).end();
  });
  return router;
}
