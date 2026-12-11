import React, { useId } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow, { unknownValue } from "../../components/ListRow.jsx";
import StorageMark from "../../components/StorageMark.jsx";
import { routePath } from "../../app/routes.js";
import { accountsHubCopy as hubCopy } from "../../lib/i18n/messages/accounts.js";
import { assistantPdfCopy as pdfCopy } from "../../lib/i18n/messages/assistant-pdf.js";
import { assistantCopy } from "../../lib/i18n/messages/assistants.js";
import { connectionCopy } from "../../lib/i18n/messages/connections.js";
import { connectionSummary } from "../provider-connections/connection-summary.js";
import useAssistants from "../assistants/useAssistants.js";
import ProblemMarker from "../connections/ProblemMarker.jsx";
import { rowHasProblem } from "../connections/connection-categories.js";
import { keyStorage } from "../connections/storage-marks.js";
import useSshVault from "../ssh/useSshVault.js";
import AddLabel from "./AddLabel.jsx";
import { itemRoute } from "./accounts-items.js";
import { usageEntry, usageValue } from "./account-usage-view.js";

function HubGroup({ title, hint, action, children }) {
  const id = useId();
  return (
    <section className="accounts-group" aria-labelledby={`${id}-label`}>
      <GroupLabel id={`${id}-label`} hint={hint} action={action}>
        {title}
      </GroupLabel>
      {typeof children === "function" ? children(`${id}-label`) : children}
    </section>
  );
}

// `storage`: the entry's storage mark (storage-marks.js), or null for none.
function ItemRow({ section, id, selected, navigate, flagged, label, storage, ...row }) {
  const route = itemRoute(section, id);
  const current = selected?.section === section && selected.item === id;
  const problem = rowHasProblem(flagged, id);
  return (
    <ListRow
      {...row}
      label={
        problem || storage ? (
          <>
            {label}
            {problem && <ProblemMarker />}
            {storage && <StorageMark {...storage} />}
          </>
        ) : (
          label
        )
      }
      href={routePath(route)}
      onClick={() => navigate(route)}
      current={current}
      className={[current ? "is-selected" : "", problem ? "has-problem" : ""]
        .filter(Boolean)
        .join(" ")}
    />
  );
}

/**
 * The entry lists of model access and services for agents (Zugänge); `groups` names
 * the ones a page shows. Native CLI accounts are listed by Coding › Accounts
 * (web/features/coding/accounts/). `flagged` holds per group the row ids with a
 * problem or warning (problemRowIds), which carry a warning mark. Without agents the
 * services list speech recognition alone (dictation in coding sessions uses it), then
 * `servicesOff`: the line about the rest.
 */
export default function AccountsHub({
  state,
  data,
  usage,
  agentsEnabled,
  selected,
  navigate,
  groups = ["models", "services"],
  flagged = {},
  servicesOff = null,
}) {
  const { runtime } = useAssistants();
  const { vaultMode } = useSshVault();
  const ready = runtime.availability === "ready";
  const connections = state.providerConnections || [];
  const row = { selected, navigate, flagged: flagged.models };
  const serviceRow = { selected, navigate, flagged: flagged.services };
  const speech = assistantCopy.speech;
  const webSearch = assistantCopy.webSearch;
  return (
    <div className="accounts-hub">
      <p className="accounts-intro">{hubCopy.intro}</p>
      {groups.includes("models") && (
        <HubGroup
          title={hubCopy.groups.models}
          hint={connectionCopy.description}
          action={{
            label: <AddLabel text={connectionCopy.add} />,
            onClick: () => navigate(itemRoute("models", "new")),
          }}
        >
          {(labelId) => (
            <>
              {agentsEnabled && <ErrorMessage error={data.chatgptError} />}
              {!connections.length && (
                <p className="accounts-note">{connectionCopy.empty}</p>
              )}
              <ListCard labelledBy={labelId}>
                {connections.map((connection) => (
                  <ItemRow
                    key={connection.id}
                    section="models"
                    id={connection.id}
                    {...row}
                    label={connection.name}
                    storage={keyStorage(
                      vaultMode,
                      connection.keyStorage,
                      connection.keyFileReason,
                    )}
                    sub={connectionSummary(connection).join(" · ")}
                    value={usageValue(usageEntry(usage, "connection", connection.id))}
                  />
                ))}
                {agentsEnabled &&
                  (data.chatgpt || []).map((account) => (
                    <ItemRow
                      key={account.id}
                      section="models"
                      id={account.id}
                      {...row}
                      label={account.name}
                      sub={hubCopy.chatgptSub(
                        assistantCopy.accountStatus[ready ? account.status : "offline"] ||
                          assistantCopy.accountStatus.unknown,
                      )}
                      value={usageValue(usageEntry(usage, "chatgpt", account.id))}
                    />
                  ))}
                {agentsEnabled && (
                  <ItemRow
                    section="models"
                    id="chatgpt"
                    {...row}
                    label={assistantCopy.accountsTitle}
                    sub={hubCopy.chatgptConnectSub}
                  />
                )}
              </ListCard>
            </>
          )}
        </HubGroup>
      )}
      {groups.includes("services") && (
        <HubGroup title={hubCopy.groups.services}>
          {(labelId) => (
            <>
              <ErrorMessage error={data.speechError} />
              {/* An error from before agents were switched off is no longer shown. */}
              {agentsEnabled && <ErrorMessage error={data.webSearchError} />}
              {agentsEnabled && <ErrorMessage error={data.pdfModelError} />}
              <ListCard labelledBy={labelId}>
                <ItemRow
                  section="services"
                  id="speech"
                  {...serviceRow}
                  label={speech.title}
                  storage={keyStorage(
                    vaultMode,
                    data.speech?.keyStorage,
                    data.speech?.keyFileReason,
                  )}
                  sub={
                    data.speech
                      ? `${hubCopy.speechProvider} · ${data.speech.hasSecret ? speech.saved : speech.missing}`
                      : unknownValue
                  }
                  // Without agents no agent uses it; dictation has no usage count.
                  value={agentsEnabled ? usageValue(usageEntry(usage, "speech")) : ""}
                />
                {agentsEnabled && (
                  <>
                    <ItemRow
                      section="services"
                      id="web-search"
                      {...serviceRow}
                      label={webSearch.title}
                      storage={keyStorage(
                        vaultMode,
                        data.webSearch?.braveKeyStorage,
                        data.webSearch?.braveKeyFileReason,
                      )}
                      sub={
                        data.webSearch
                          ? `${hubCopy.searchProviders[data.webSearch.provider] ?? data.webSearch.provider} · ${data.webSearch.ready ? webSearch.ready : hubCopy.notReady}`
                          : unknownValue
                      }
                      value={usageValue(usageEntry(usage, "web-search"))}
                    />
                    <ItemRow
                      section="services"
                      id="pdf-model"
                      {...serviceRow}
                      label={pdfCopy.title}
                      sub={
                        data.pdfModel
                          ? data.pdfModel.modelId
                            ? `${data.pdfModel.modelId} · ${data.pdfModel.ready ? pdfCopy.ready : hubCopy.notReady}`
                            : pdfCopy.notSet
                          : unknownValue
                      }
                      value={usageValue(usageEntry(usage, "pdf-model"))}
                    />
                  </>
                )}
              </ListCard>
              {!agentsEnabled && servicesOff}
            </>
          )}
        </HubGroup>
      )}
    </div>
  );
}
