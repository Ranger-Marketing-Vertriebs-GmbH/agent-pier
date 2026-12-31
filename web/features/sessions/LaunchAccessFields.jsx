import React, { useId } from "react";
import AnchoredSelect from "../../components/AnchoredSelect.jsx";
import ProviderModelPicker from "../providers/ProviderModelPicker.jsx";
import { routeLabel } from "../provider-connections/route-label.js";
import { connectionCopy as copy } from "../../lib/i18n/messages/connections.js";
import { connectionProviderName } from "../provider-connections/provider-name.js";
import { launchDialogCopy as launchCopy } from "../../lib/i18n/messages/sessions.js";
import { isLocalAccount } from "./launch-preferences.js";
export default function LaunchAccessFields({
  access,
  onAccessChange,
  taskProfileSelected = false,
  sandbox = true,
}) {
  const modelHelpId = useId(),
    rememberedId = useId(),
    localId = useId();
  const accessRemembered = access.accessRemembered && !taskProfileSelected;
  // The host's own CLI login, not an account AgentPier manages.
  const local = isLocalAccount(access.account);
  const describedBy =
    [accessRemembered && rememberedId, local && localId].filter(Boolean).join(" ") ||
    undefined;
  const sandboxDisabled = !access.sandboxAvailable || taskProfileSelected;
  // A login the chosen sandbox cannot read: the session would start signed out.
  const hiddenLogin =
    access.nonoProfile && !sandboxDisabled && access.account
      ? access.hiddenLogins?.[access.account.id]
      : null;
  // `sandbox={false}` leaves the sandbox out, for a launch that cannot carry one.
  const sandboxFields = sandbox && (
    <fieldset>
      <legend>{launchCopy.sandboxSection}</legend>
      <label>
        {launchCopy.sandboxProfile}
        <AnchoredSelect
          label={launchCopy.sandboxProfile}
          value={access.nonoProfile || ""}
          disabled={sandboxDisabled}
          onChange={(value) => access.setNonoProfile(value || null)}
          options={[
            { value: "", label: launchCopy.noSandboxProfile },
            ...access.sandboxProfiles.map((name) => {
              const refused = access.refusedProfiles.includes(name);
              return {
                value: name,
                label: refused ? launchCopy.sandboxProfileRefused(name) : name,
                disabled: refused,
              };
            }),
          ]}
        />
      </label>
      {!access.sandboxAvailable ? (
        <p className="field-description">{launchCopy.sandboxUnavailable}</p>
      ) : taskProfileSelected ? (
        <p className="field-description">{launchCopy.sandboxUnavailableForTaskProfile}</p>
      ) : (
        access.nonoProfile && (
          <p className="field-description">{launchCopy.sandboxHint}</p>
        )
      )}
      {!sandboxDisabled && access.refusedProfiles.length > 0 && (
        <p className="field-description">{launchCopy.sandboxProfilesRefused}</p>
      )}
      {hiddenLogin && (
        <p className="form-note launch-mode-warning" role="note">
          {hiddenLogin === "local"
            ? launchCopy.sandboxLoginLocal
            : launchCopy.sandboxLoginPending}
        </p>
      )}
    </fieldset>
  );
  if (access.tool === "shell") return sandboxFields || null;
  return (
    <>
      <label>
        {copy.access}
        <AnchoredSelect
          label={copy.access}
          describedBy={describedBy}
          value={access.accessId}
          required
          onChange={onAccessChange}
          options={[
            ...access.accounts.map((account) => ({
              value: account.id,
              label: account.name + (account.provider ? ` · ${copy.legacy}` : ""),
            })),
            ...access.connections.map((connection) => {
              const route = connection.toolRoutes?.[access.tool];
              return {
                value: `provider:${connection.id}`,
                label: [
                  connection.name,
                  connectionProviderName(connection),
                  ...(route ? [routeLabel(route)] : []),
                  ...(connection.launchable ? [] : [copy.keyMissing]),
                ].join(" · "),
                disabled: !connection.launchable,
              };
            }),
            ...(!access.accounts.length && !access.connections.length
              ? [{ value: "", label: copy.noAccess }]
              : []),
          ]}
        />
      </label>
      {accessRemembered && (
        <p className="field-description" id={rememberedId}>
          {launchCopy.rememberedFromLastSession}
        </p>
      )}
      {access.connection ? (
        <>
          <p className="field-description">{copy.isolated}</p>
          <ProviderModelPicker
            catalog={access.catalog}
            tool={access.tool}
            modelId={access.modelId}
            setModel={access.setModel}
            query={access.query}
            setQuery={access.setQuery}
          />
        </>
      ) : access.account?.provider ? (
        <p className="field-description">{copy.legacyLaunch}</p>
      ) : (
        <>
          {local && (
            <p className="field-description" id={localId}>
              {copy.localLaunch}
            </p>
          )}
          <label>
            {copy.nativeModel}
            <input
              aria-label={copy.nativeModel}
              aria-describedby={modelHelpId}
              value={access.nativeModelId}
              onChange={(event) => access.setNativeModel(event.target.value)}
              maxLength={160}
              placeholder={copy.nativeDefault}
            />
            <small id={modelHelpId} className="field-description">
              {copy.nativeModelHelp}
            </small>
          </label>
        </>
      )}
      {sandboxFields}
    </>
  );
}
