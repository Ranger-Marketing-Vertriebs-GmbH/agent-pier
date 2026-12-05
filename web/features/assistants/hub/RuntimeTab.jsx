import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import ErrorMessage from "../../../components/ErrorMessage.jsx";
import GroupLabel from "../../../components/GroupLabel.jsx";
import ListCard from "../../../components/ListCard.jsx";
import { NumberRow } from "../../../components/ListRow.jsx";
import SaveBar from "../../../components/SaveBar.jsx";
import UnsavedChangesSheet from "../../../components/UnsavedChangesSheet.jsx";
import { agentsHubCopy as copy } from "../../../lib/i18n/messages/agents-hub.js";
import { assistantAdvancedCopy } from "../../../lib/i18n/messages/assistant-advanced.js";
import { assistantCopy } from "../../../lib/i18n/messages/assistants.js";
import { settingsPageCopy } from "../../../lib/i18n/messages/settings.js";
import useTabDraft from "../../../lib/settings/useTabDraft.js";
import { CleanupGroup } from "../../dashboard/StorageCleanup.jsx";
import CleanupDependencies from "../../dashboard/CleanupDependencies.jsx";
import DreamingGroup, { DreamingConfirmation } from "../../settings/DreamingGroup.jsx";
import { capacityRange } from "../../settings/settings-steps.js";
import { assistantApi } from "../assistant-api.js";
import AssistantRuntimeUpdates from "../AssistantRuntimeUpdates.jsx";
import RestartConfirmation from "../RestartConfirmation.jsx";
import RuntimeSlot, { describedFieldCopy } from "../RuntimeSlot.jsx";
import useAssistants from "../useAssistants.js";
import useDreaming from "../useDreaming.js";
import { landOn } from "../transcript-scroll.js";
import { ownList } from "./advanced-scopes.js";
import HubFrame from "./HubFrame.jsx";
import RuntimeAdvancedGroup from "./RuntimeAdvancedGroup.jsx";
import RuntimeFeatureGroup from "./RuntimeFeatureGroup.jsx";
import RuntimeServiceGroup from "./RuntimeServiceGroup.jsx";
import SemanticMemoryGroup, { semanticMemorySection } from "./SemanticMemoryGroup.jsx";
import {
  advancedKey,
  advancedRangeError,
  capacityError,
  ownFieldError,
  runtimeServer,
  runtimeSteps,
} from "./runtime-draft.js";
import "../../dashboard/storage-cleanup.css";

import { useRuntimeGuard } from "./RuntimeOff.jsx";

const teamCopy = assistantCopy.team;

// The groups a `section=` link scrolls to.
const sectionIds = {
  advanced: "agents-runtime-advanced",
  storage: "agents-runtime-storage",
  "memory-search": semanticMemorySection,
  // The first group a runtime registers itself (the slot `hub.runtime`).
  runtimes: "agents-runtime-runtimes",
};

function useAdvancedSettings() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(async (signal) => {
    try {
      const next = await assistantApi.advancedSettings(signal);
      setData(next);
      setError("");
      return next;
    } catch (e) {
      if (e?.name !== "AbortError") setError(assistantAdvancedCopy.loadFailed);
      return null;
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);
  // A setting this build has no texts for (a newer server) is left out.
  const settings = useMemo(
    () => (data?.settings || []).filter((s) => assistantAdvancedCopy.settings[s.id]),
    [data],
  );
  // Each runtime's own described fields, likewise only those with texts here.
  const own = useMemo(() => ownList(data, describedFieldCopy), [data]);
  return { data, setData, settings, own, error, load };
}

/**
 * Laufzeit (handoff 5.2): everything of the former Agentendienst page and its
 * Erweitert subpage in one draft. Real actions (service, updates, cleanup) stay
 * immediate; the save bar keeps the existing server calls, each with its revision.
 */
export function RuntimeOn({ frame, feature, section }) {
  const { teamSettings, refresh } = useAssistants();
  const { dreaming, error: dreamingError, refresh: refreshDreaming } = useDreaming();
  const advanced = useAdvancedSettings();
  const draft = useTabDraft({
    server: runtimeServer({
      enabled: feature.enabled,
      teamSettings,
      dreaming,
      advanced: advanced.data,
    }),
    revisions: { team: teamSettings?.revision, dreaming: dreaming?.revision },
    // A missed change event would leave Reload and Overwrite on stale props.
    refresh: async () => {
      const [{ teamSettings: fresh }, freshDreaming, freshAdvanced] = await Promise.all([
        assistantApi.list(),
        assistantApi.dreaming(),
        advanced.load(),
      ]);
      refresh();
      refreshDreaming().catch(() => {});
      return {
        server: runtimeServer({
          enabled: feature.enabled,
          teamSettings: fresh,
          dreaming: freshDreaming,
          advanced: freshAdvanced,
        }),
        revisions: { team: fresh?.revision, dreaming: freshDreaming?.revision },
      };
    },
  });
  const steps = runtimeSteps({
    api: assistantApi,
    setEnabled: feature.setEnabled,
    refresh: { assistants: refresh, dreaming: refreshDreaming },
    settings: advanced.settings,
    own: advanced.own,
    onAdvanced: advanced.setData,
  });
  const save = () => draft.save(steps);
  const sheet = useRuntimeGuard(draft, save);
  // Any change withdraws an open restart question; it was about the previous state.
  const edit = (key) => (value) => {
    if (draft.confirmation?.kind === "restart") draft.confirmation.cancel();
    draft.set(key, value);
  };
  const changed = (key) => draft.changedKeys.includes(key);
  const fieldError =
    (changed("hostMaxConcurrent") && capacityError(draft.values)) ||
    advanced.settings
      .map((s) =>
        changed(advancedKey(s.id))
          ? advancedRangeError(s, draft.values[advancedKey(s.id)])
          : "",
      )
      .find(Boolean) ||
    advanced.own
      .map(({ field, key, text }) =>
        changed(key) ? ownFieldError(field, draft.values[key], text.label) : "",
      )
      .find(Boolean) ||
    "";
  const restart = draft.confirmation?.kind === "restart" ? draft.confirmation : null;
  // `section=advanced|storage` lands on the group once the advanced values above it
  // have loaded (or failed), once per link, and keeps it in view while the pushed
  // groups above it (the update status, teams, dreaming) still arrive (landOn).
  // `section=runtimes` lands on the runtimes' own groups once their slot read the
  // runtime list, which is what puts them on screen.
  // The section the page last landed on: a link to another group lands again.
  const landed = useRef(null);
  const advancedSettled = Boolean(advanced.data || advanced.error);
  const [slotSettled, setSlotSettled] = useState(false);
  const onSlotSettled = useCallback(() => setSlotSettled(true), []);
  const settled = section === "runtimes" ? slotSettled : advancedSettled;
  useEffect(() => {
    if (!sectionIds[section]) {
      landed.current = null;
      return;
    }
    if (landed.current === section || !settled) return;
    const target = document.getElementById(sectionIds[section]);
    if (!target) return;
    landed.current = section;
    return landOn(target);
  }, [section, settled]);
  const slotContext = useMemo(() => ({ navigate: frame.navigate }), [frame.navigate]);
  const teamId = useId();
  // Only the host capacity changed: the bar names the team settings, as before.
  const teamOnly =
    draft.changedKeys.length > 0 &&
    draft.changedKeys.every((key) => key === "hostMaxConcurrent");
  return (
    <HubFrame
      {...frame}
      bar={
        <SaveBar
          draft={draft}
          onSave={save}
          onOverwrite={() => draft.overwrite(steps)}
          saveLabel={teamOnly ? teamCopy.save : settingsPageCopy.saveSettings}
        />
      }
    >
      <p className="field-description">{copy.runtime.lead}</p>
      <ErrorMessage error={dreamingError} />
      <RuntimeFeatureGroup draft={draft} feature={feature} />
      <RuntimeServiceGroup />
      <AssistantRuntimeUpdates onChange={refresh} navigate={frame.navigate} />
      <RuntimeSlot
        name="hub.runtime"
        id={sectionIds.runtimes}
        context={slotContext}
        onSettled={onSlotSettled}
      />
      <section aria-labelledby={teamId}>
        <GroupLabel id={teamId} hint={teamCopy.concurrentHint}>
          {copy.runtime.teams}
        </GroupLabel>
        <ListCard labelledBy={teamId}>
          <NumberRow
            label={teamCopy.capacity}
            value={draft.values.hostMaxConcurrent ?? ""}
            min={capacityRange.min}
            max={capacityRange.max}
            disabled={!teamSettings || draft.saving}
            onChange={edit("hostMaxConcurrent")}
          />
        </ListCard>
      </section>
      <DreamingGroup
        values={draft.values}
        set={draft.set}
        disabled={!dreaming || draft.saving}
        savedZone={draft.base.dreamingTimeZone}
      />
      <SemanticMemoryGroup />
      <RuntimeAdvancedGroup
        data={advanced.data}
        settings={advanced.settings}
        loadError={advanced.error}
        values={draft.values}
        edit={edit}
        disabled={draft.saving}
      />
      <ErrorMessage error={fieldError} />
      <section id={sectionIds.storage} aria-labelledby={`${teamId}-storage`}>
        <GroupLabel id={`${teamId}-storage`}>{copy.runtime.storage}</GroupLabel>
        <CleanupGroup
          id="dependencies"
          List={CleanupDependencies}
          action="agent-dependencies-cleanup"
        />
      </section>
      {restart && (
        <RestartConfirmation
          affected={restart.data?.affected}
          busy={false}
          onConfirm={restart.confirm}
          onCancel={restart.cancel}
        />
      )}
      <DreamingConfirmation confirmation={draft.confirmation} />
      <UnsavedChangesSheet {...sheet} />
    </HubFrame>
  );
}
