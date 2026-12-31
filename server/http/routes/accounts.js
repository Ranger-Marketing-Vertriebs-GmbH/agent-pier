import { serverMessages } from "../../lib/i18n/de.js";
import { Router } from "express";
import { problem } from "../../lib/storage.js";
import { accountUsage } from "../../features/accounts/account-usage.js";
import {
  deleteOpenCodeCopy,
  openCodeCopies,
} from "../../features/clis/opencode/account-copies.js";
import { publicSession } from "../../features/sessions/session-public.js";
export function accountsRoutes(services) {
  const { accounts, plugins, activeFor, launch, mutateAccount } = services;
  const router = Router();
  // Registered first so an `/accounts/:id` read can never shadow it.
  router.get("/accounts/usage", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await accountUsage(services));
  });
  router.get("/accounts/limits", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(services.planLimits.view());
  });
  // The round runs on; its progress arrives on the live topic `accounts.limits`.
  router.post("/accounts/limits/refresh", (_req, res) => {
    void services.planLimits.refresh();
    res.status(202).json(services.planLimits.view());
  });
  router.get("/accounts/:id/auth-status", async (req, res) =>
    res.json(await services.accountAuthStatus.get(req.params.id)),
  );
  router.get("/accounts/:id/opencode-copies", (req, res) =>
    res.json(openCodeCopies(accounts, req.params.id)),
  );
  router.delete("/accounts/:id/opencode-copies/:copy", async (req, res) => {
    await deleteOpenCodeCopy(accounts, req.params.id, req.params.copy);
    res.status(204).end();
  });
  // The model key vault saves catalog-provider keys (vault mode); resolve it per request.
  router.post("/accounts", async (req, res) =>
    res
      .status(201)
      .json(
        await (services.modelKeys?.createAccount(req.body) ?? accounts.create(req.body)),
      ),
  );
  // Without a running plan limits read, whose CLI may write into the account's profile.
  const exclusive = (id, operation) =>
    services.planLimits?.exclusive(id, operation) ?? operation();
  async function assertMutable(id, requiresIdle, message) {
    const active = requiresIdle && (await activeFor(id));
    if (plugins.isBusy(id))
      throw problem(serverMessages.accounts.waitForPluginOperation, 409);
    if (active) throw problem(message, 409);
  }
  router.patch("/accounts/:id", async (req, res) => {
    const changesCredentials =
      !!req.body?.apiKey ||
      req.body?.removeApiKey === true ||
      Object.hasOwn(req.body || {}, "provider");
    const update = async () => {
      await assertMutable(
        req.params.id,
        changesCredentials,
        serverMessages.accounts.stopBeforeKeyChange,
      );
      return await (services.modelKeys?.updateAccount(req.params.id, req.body) ??
        accounts.update(req.params.id, req.body));
    };
    const account = await mutateAccount(req.params.id, () =>
      changesCredentials ? exclusive(req.params.id, update) : update(),
    );
    res.json(account);
  });
  router.delete("/accounts/:id", async (req, res) => {
    const remove = async () => {
      await assertMutable(req.params.id, true, serverMessages.accounts.stopBeforeDelete);
      await (services.modelKeys?.removeAccount(req.params.id) ??
        accounts.remove(req.params.id));
      // A pending brokered MCP login of the account must not write into it later.
      services.codexMcpLogins?.prune();
    };
    await mutateAccount(req.params.id, () => exclusive(req.params.id, remove));
    res.status(204).end();
  });
  router.post("/accounts/:id/login", async (req, res) =>
    res
      .status(201)
      .json(
        publicSession(
          await exclusive(req.params.id, () =>
            launch({ accountId: req.params.id }, true),
          ),
        ),
      ),
  );
  return router;
}
