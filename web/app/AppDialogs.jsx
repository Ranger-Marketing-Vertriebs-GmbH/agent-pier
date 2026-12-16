import { commonCopy } from "../lib/i18n/messages/common.js";
import { appDialogsCopy as copy } from "../lib/i18n/messages/app.js";
import React from "react";
import api from "../lib/api.js";
import { names, utilityPages } from "../lib/providers.js";
import Modal from "../components/Modal.jsx";
import AsyncForm from "../components/AsyncForm.jsx";
import LaunchDialog from "../features/sessions/LaunchDialog.jsx";
import { leavesAfterRemoval } from "./removed-session.js";
import { forgetCachedChat } from "../features/chat/chat-session-cache.js";
import { seedChatDraft } from "../features/chat/chat-draft-seed.js";
import ToolInstaller from "../features/tools/ToolInstaller.jsx";
import ReaDialog from "../features/tools/ReaDialog.jsx";
import CraftAnythingDialog from "../features/tools/CraftAnythingDialog.jsx";
import { toolInstallerCopy } from "../lib/i18n/messages/tools.js";
import { cliDefinition, isCodingCli } from "../../server/features/clis/catalog.js";
export default function AppDialogs({
  modal,
  state,
  close,
  created,
  refresh,
  launch,
  update,
  page,
  select,
  route,
}) {
  return (
    <>
      {" "}
      {modal?.type === "launch" && (
        <LaunchDialog
          state={state}
          tool={modal.tool}
          initialCwd={modal.cwd}
          initialProfile={modal.profile}
          initialAccess={modal.accessId}
          initialModsAuthor={Boolean(modal.modsAuthor)}
          ticket={modal.ticket}
          close={close}
          created={
            modal.draft
              ? async (session) => {
                  // Only a started session gets the idea, as a draft the owner sends.
                  await seedChatDraft(session, modal.draft);
                  return created(session);
                }
              : created
          }
          update={update}
        />
      )}
      {modal?.type === "rea" && (
        <ReaDialog request={api} refresh={refresh} close={close} />
      )}
      {modal?.type === "craft-anything" && (
        <CraftAnythingDialog request={api} refresh={refresh} close={close} />
      )}
      {["install", "update"].includes(modal?.type) && (
        <Modal
          title={
            modal.type === "update"
              ? toolInstallerCopy.updateTitle(names[modal.tool])
              : commonCopy.installTitle(names[modal.tool])
          }
          close={close}
        >
          <ToolInstaller
            key={modal.tool}
            tool={modal.tool}
            update={modal.type === "update"}
            request={api}
            refresh={refresh}
            close={close}
            launch={() => launch(modal.tool)}
            configure={
              utilityPages[modal.tool] ? () => page(utilityPages[modal.tool]) : undefined
            }
          />
        </Modal>
      )}
      {modal &&
        ["rename", "stop", "remove", "removeTool", "deleteAccount", "login"].includes(
          modal.type,
        ) && (
          <Modal
            title={
              {
                rename: commonCopy.renameSession,
                stop: copy.titleStop,
                remove: copy.titleRemove,
                removeTool: copy.titleRemoveTool(modal.item.name),
                deleteAccount: copy.titleDeleteAccount,
                login: commonCopy.signInTitle(names[modal.item.tool]),
              }[modal.type]
            }
            close={close}
          >
            <AsyncForm
              close={close}
              danger={["stop", "remove", "removeTool", "deleteAccount"].includes(
                modal.type,
              )}
              button={
                {
                  rename: commonCopy.save,
                  stop: commonCopy.stopNow,
                  remove: commonCopy.removeNow,
                  removeTool: commonCopy.removeNow,
                  deleteAccount: commonCopy.deleteAccount,
                  login: copy.buttonLogin,
                }[modal.type]
              }
              submit={async (data) => {
                const item = modal.item;
                if (modal.type === "login") {
                  const session = await api(`/accounts/${item.id}/login`, "POST");
                  await created(session);
                  return;
                }
                if (modal.type === "rename")
                  await api(`/sessions/${item.id}`, "PATCH", {
                    name: data.get("name").trim(),
                  });
                if (modal.type === "stop") await api(`/sessions/${item.id}/stop`, "POST");
                if (modal.type === "remove") {
                  await api(`/sessions/${item.id}`, "DELETE");
                  forgetCachedChat(item.id);
                  // A split view or another page stays; only the session page leaves.
                  if (leavesAfterRemoval(route, item.id)) select(null);
                }
                if (modal.type === "removeTool")
                  await api(`/tools/${encodeURIComponent(item.tool)}`, "DELETE");
                if (modal.type === "deleteAccount")
                  await api(`/accounts/${item.id}`, "DELETE");
                await refresh();
                close();
              }}
            >
              {modal.type === "rename" ? (
                <label>
                  {copy.renamedSessionLabel}
                  <input
                    name="name"
                    required
                    maxLength={100}
                    defaultValue={modal.item.name}
                    autoFocus
                  />
                </label>
              ) : (
                <p className="confirm-copy">
                  {
                    {
                      stop: copy.confirmCopyStop(modal.item.name),
                      remove: copy.confirmCopyRemove(modal.item.name),
                      removeTool: copy.confirmCopyRemoveTool(modal.item.name),
                      deleteAccount: copy.confirmCopyDeleteAccount(
                        modal.item.name,
                        isCodingCli(modal.item.tool) &&
                          cliDefinition(modal.item.tool).capabilities.keychainCredentials
                          ? copy.keychainRetention
                          : "",
                      ),
                      login: copy.confirmCopyLogin(modal.item.name),
                    }[modal.type]
                  }
                </p>
              )}
            </AsyncForm>
          </Modal>
        )}
    </>
  );
}
