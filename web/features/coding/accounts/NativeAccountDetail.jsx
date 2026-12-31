import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import AnchoredSelect from "../../../components/AnchoredSelect.jsx";
import GroupLabel from "../../../components/GroupLabel.jsx";
import Icon from "../../../components/Icon.jsx";
import ListCard from "../../../components/ListCard.jsx";
import ListRow, { CheckboxRow } from "../../../components/ListRow.jsx";
import { SkeletonLabel } from "../../../components/Skeleton.jsx";
import { names } from "../../../lib/providers.js";
import { cliDefinition } from "../../../../server/features/clis/catalog.js";
import { sameValue } from "../../../lib/settings/draft-state.js";
import { commonCopy } from "../../../lib/i18n/messages/common.js";
import { connectionCopy } from "../../../lib/i18n/messages/connections.js";
import { planLimitsCopy } from "../../../lib/i18n/messages/plan-limits.js";
import { providerCopy } from "../../../lib/i18n/messages/providers.js";
import {
  accountDialogCopy as dialogCopy,
  accountsHubCopy as hubCopy,
  accountsPageCopy as copy,
} from "../../../lib/i18n/messages/accounts.js";
import ProviderAccountSummary from "../../providers/ProviderAccountSummary.jsx";
import AccountDetail, { AccountSaveBar } from "../../accounts/AccountDetail.jsx";
import PlanLimitBars from "../../accounts/limits/PlanLimitBars.jsx";
import PlanLimitSkeleton from "../../accounts/limits/PlanLimitSkeleton.jsx";
import { canHavePlanLimits } from "../../accounts/limits/plan-limits-view.js";
import usePlanLimits from "../../accounts/limits/usePlanLimits.js";
import FieldRow from "../../accounts/FieldRow.jsx";
import LegacyProviderEditor from "./LegacyProviderEditor.jsx";
import { shouldSubmitOnEnter } from "../../chat/enter-submit.js";
import NativeAccountActions from "./NativeAccountActions.jsx";
import OpenCodeDataCopies from "./OpenCodeDataCopies.jsx";
import UsedByGroup from "../../accounts/UsedByGroup.jsx";
import { authOf } from "./useAccountAuthStates.js";
import useAccountDraft from "../../accounts/useAccountDraft.js";
import { cliAccountRoute, cliAccountTitle } from "./cli-accounts.js";
import {
  keyChangeRequired,
  nativeAccountStep,
  nativeAccountValues,
} from "./native-account-save.js";

function SignInGroup({ account, auth, state, act, refresh }) {
  if (account.provider || account.internal) return null;
  return (
    <section className="accounts-detail-group">
      <GroupLabel>{hubCopy.accountActions}</GroupLabel>
      <div className="account-actions accounts-actions-row">
        <NativeAccountActions
          account={account}
          auth={auth}
          state={state}
          act={act}
          refresh={refresh}
        />
      </div>
    </section>
  );
}

// A session limit, a weekly one and the age, as most accounts have them.
const USUAL_LINES = 3;

// The account's plan limits as on the start page; nothing for an account without any
// (a key or a provider, another CLI). `expected`: hold their room until they are known.
function PlanLimitsGroup({ accountId, expected }) {
  const id = useId();
  const { accounts, loading, now } = usePlanLimits();
  const account = accounts?.find((entry) => entry.id === accountId);
  const waiting = loading && expected;
  if (!account && !waiting) return null;
  return (
    <section
      className="accounts-detail-group"
      aria-labelledby={id}
      aria-busy={waiting || undefined}
    >
      <GroupLabel id={id}>{planLimitsCopy.title}</GroupLabel>
      <ListCard labelledBy={id}>
        {account ? (
          <PlanLimitBars account={account} now={now} showAge />
        ) : (
          <>
            <SkeletonLabel />
            <PlanLimitSkeleton lines={USUAL_LINES} />
          </>
        )}
      </ListCard>
    </section>
  );
}

/** A native CLI account (Coding › Accounts): local profiles read only, managed ones editable. */
export default function NativeAccountDetail({
  entry,
  usage,
  agentsEnabled,
  state,
  refresh,
  navigate,
  act,
  authStates,
}) {
  const account = entry.kind === "cli-account" ? entry.record : null;
  const managed = !account || account.kind === "managed";
  const signature = JSON.stringify([account?.id, account?.name, account?.provider]);
  const server = useMemo(
    () => nativeAccountValues(account, state.tools),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  );
  const formRef = useRef(null);
  const [created, setCreated] = useState(null);
  const [legacy, setLegacy] = useState({
    ready: true,
    providerId: account?.provider?.id || "",
  });
  const [generation, setGeneration] = useState(0);
  const reported = useRef(null);
  const form = useAccountDraft({
    server,
    tab: cliAccountTitle(entry),
    entry,
    steps: [
      nativeAccountStep({
        account,
        label: account ? commonCopy.save : commonCopy.createAccount,
        saved: async (result) => {
          await refresh();
          if (!account) setCreated(result.id);
        },
      }),
    ],
  });
  const { draft } = form;
  const values = draft.values;
  const live = useRef(draft);
  live.current = draft;
  // After a create, show the new account in place of the empty form (Back skips it).
  useEffect(() => {
    if (created && !draft.dirty) navigate(cliAccountRoute(created), true);
  }, [created, draft.dirty, navigate]);
  const onLegacy = useCallback(({ value, ready, providerId }) => {
    reported.current = value;
    setLegacy({ ready, providerId });
    if (!sameValue(live.current.values.provider, value))
      live.current.set("provider", value);
  }, []);
  // Cancel or a saved change returns `provider` to null: start the editor afresh.
  useEffect(() => {
    if (values.provider === null && reported.current !== null) {
      reported.current = null;
      setGeneration((value) => value + 1);
    }
  }, [values.provider]);
  const description = !account
    ? ""
    : account.kind === "local"
      ? copy.localProfileDescription
      : account.hasSecret
        ? copy.managedProfileWithKey
        : copy.managedProfileDescription;
  const keyChange = keyChangeRequired(values, account, legacy.providerId);
  const tools = (state.tools || []).filter((item) => item.id !== "shell");
  return (
    <AccountDetail
      title={cliAccountTitle(entry)}
      destructive={
        account?.kind === "managed" && (
          <button
            type="button"
            className="button secondary danger-text"
            onClick={() => act("deleteAccount", account)}
          >
            {commonCopy.deleteAccount}
          </button>
        )
      }
      bar={
        managed && (
          <AccountSaveBar
            form={form}
            formRef={formRef}
            saveLabel={account ? commonCopy.save : commonCopy.createAccount}
            saveDisabled={!legacy.ready || keyChange}
          />
        )
      }
    >
      {account && (
        <ListCard>
          <ListRow
            icon={<Icon name="shield" size={14} />}
            label={names[account.tool]}
            sub={description}
            value={account.kind === "local" ? commonCopy.local : undefined}
          />
        </ListCard>
      )}
      {account && (
        <SignInGroup
          account={account}
          auth={authOf(authStates, account)}
          state={state}
          act={act}
          refresh={refresh}
        />
      )}
      {account && (
        <PlanLimitsGroup
          key={account.id}
          accountId={account.id}
          expected={
            canHavePlanLimits(account) &&
            tools.some(({ id, installed }) => id === account.tool && installed)
          }
        />
      )}
      {account?.provider && (
        <section className="accounts-detail-group">
          <p className="field-description">{connectionCopy.legacy}</p>
          <ProviderAccountSummary account={account} />
        </section>
      )}
      {managed && (
        <form
          ref={formRef}
          className="accounts-detail-group"
          onSubmit={(event) => {
            event.preventDefault();
            form.save();
          }}
          // Two text fields and no submit button: browsers do not submit on Enter
          // by themselves, so a field's Enter saves (as the save bar does). An IME's
          // Enter (isComposing or keyCode 229) confirms its text instead, and keys from
          // a select's menu, portaled outside the form, still bubble here through React.
          onKeyDown={(event) => {
            if (
              !shouldSubmitOnEnter(event, false) ||
              event.defaultPrevented ||
              !event.currentTarget.contains(event.target) ||
              event.target.tagName !== "INPUT" ||
              event.target.type === "checkbox"
            )
              return;
            event.preventDefault();
            event.currentTarget.requestSubmit();
          }}
        >
          <fieldset disabled={draft.saving}>
            <p className="field-description">{dialogCopy.profileIsolationDescription}</p>
            <ListCard>
              <FieldRow label={commonCopy.accountName}>
                <input
                  name="name"
                  required
                  autoFocus={!account}
                  maxLength={100}
                  value={values.name}
                  placeholder={dialogCopy.accountNamePlaceholder}
                  onChange={(event) => draft.set("name", event.target.value)}
                />
              </FieldRow>
              {!account && (
                <FieldRow label={dialogCopy.toolLabel}>
                  <AnchoredSelect
                    label={dialogCopy.toolLabel}
                    value={values.tool}
                    onChange={(tool) => draft.set("tool", tool)}
                    options={tools.map((item) => ({
                      value: item.id,
                      label:
                        item.name +
                        (!item.installed ? dialogCopy.uninstalledToolSuffix : ""),
                    }))}
                  />
                </FieldRow>
              )}
              <FieldRow label={dialogCopy.apiKeyLabel}>
                <input
                  name="apiKey"
                  type="password"
                  autoComplete="new-password"
                  value={values.apiKey}
                  disabled={values.removeApiKey}
                  placeholder={
                    account?.hasSecret
                      ? dialogCopy.savedKeyPlaceholder
                      : dialogCopy.nativeKeyPlaceholder
                  }
                  onChange={(event) => draft.set("apiKey", event.target.value)}
                />
              </FieldRow>
              {(account?.hasSecret || account?.keyStorage === "missing") && (
                <CheckboxRow
                  label={providerCopy.keyRemove}
                  checked={values.removeApiKey}
                  onChange={(checked) =>
                    draft.update({
                      removeApiKey: checked,
                      ...(checked ? { apiKey: "" } : {}),
                    })
                  }
                />
              )}
            </ListCard>
            {account?.provider && (
              <LegacyProviderEditor
                key={generation}
                account={account}
                onChange={onLegacy}
              />
            )}
            {keyChange && <p className="field-description">{providerCopy.switchKey}</p>}
            <p className="field-description">
              {legacy.providerId
                ? providerCopy.keyHelp
                : (dialogCopy.nativeAuthenticationHelp[values.tool] ??
                  dialogCopy.nativeAuthenticationHelp.other)}
            </p>
            <div className="form-note">
              <Icon name="shield" />
              {dialogCopy.formNote}
            </div>
          </fieldset>
        </form>
      )}
      {account && cliDefinition(account.tool).capabilities.dataCopies && (
        <OpenCodeDataCopies account={account} always={account.kind === "local"} />
      )}
      {account && (
        <UsedByGroup usage={usage} agentsEnabled={agentsEnabled} navigate={navigate} />
      )}
    </AccountDetail>
  );
}
