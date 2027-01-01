import React, { useEffect, useId, useState } from "react";
import GroupLabel from "../../../components/GroupLabel.jsx";
import ListCard from "../../../components/ListCard.jsx";
import ListRow, {
  RadioRow,
  ToggleRow,
  unknownValue,
} from "../../../components/ListRow.jsx";
import ReferenceRow from "../../../components/ReferenceRow.jsx";
import { routePath } from "../../../app/routes.js";
import { useCrossLink } from "../../../app/cross-link.js";
import { assistantCopy } from "../../../lib/i18n/messages/assistants.js";
import { assistantShellCopy as shellCopy } from "../../../lib/i18n/messages/assistant-shell.js";
import { assistantPdfCopy as pdfCopy } from "../../../lib/i18n/messages/assistant-pdf.js";
import { assistantSettingsCopy as settingsCopy } from "../../../lib/i18n/messages/assistant-settings.js";
import { assistantDreamingCopy as dreamingCopy } from "../../../lib/i18n/messages/assistant-dreaming.js";
import { assistantApi } from "../assistant-api.js";
import useDreaming from "../useDreaming.js";
import { shellChoices, shellEligible } from "../shell-level.js";
import { traitOf } from "../runtime-traits.js";
import { agentRoute, isPersonal, webCapabilityKeys } from "./agent-settings-fields.js";
import useCount from "./useCount.js";

const names = {
  webSearch: ["enableWebSearch", "webSearchDescription"],
  webFetch: ["enableWebFetch", "webFetchDescription"],
  browser: ["enableBrowser", "browserDescription"],
  documents: ["enableDocuments", "documentsDescription"],
  readPdfs: [() => pdfCopy.enable, () => pdfCopy.description],
  createImages: ["enableCreateImages", "createImagesDescription"],
};

/**
 * Memory and reminders switches; the saved-notes row opens the memory editor. It shows
 * no count: MEMORY.md and USER.md are not files of the `memory/` listing. While
 * dreaming is on and OpenClaw still dreams, a permanent OpenClaw agent (and a new one)
 * keeps its memory on.
 */
// `notes` false hides the notes link (a user's own agent before her opt-in).
export function MemoryGroup({ assistant, draft, go, notes = true }) {
  const id = useId();
  const copy = assistantCopy.personal;
  const saved = Boolean(assistant) && assistant.capabilities?.memory === true;
  const { dreaming } = useDreaming();
  const permanent = !assistant || (isPersonal(assistant) && !assistant.archivedAt);
  // Dreaming is the host's (OpenClaw's) where the runtime says so; on a runtime whose
  // agents dream by themselves (Hermes) the memory stays its own switch.
  const dreams = traitOf(assistant?.runtimeInfo, "agentFiles", "dreaming") === "host";
  // An OpenClaw without dreaming (`hostDreams` false) holds no agent's memory either.
  const locked =
    dreaming?.enabled === true &&
    dreaming.hostDreams === true &&
    permanent &&
    dreams &&
    draft.values.memory === true;
  return (
    <section aria-labelledby={id}>
      <GroupLabel id={id} hint={`${copy.capabilityHint} ${copy.memoryHint}`}>
        {copy.memoryGroup}
      </GroupLabel>
      <ListCard labelledBy={id}>
        <ToggleRow
          label={copy.enableMemory}
          sub={locked ? dreamingCopy.memoryLocked : copy.memoryDescription}
          checked={draft.values.memory}
          disabled={locked}
          onChange={(on) => draft.set("memory", on)}
        />
        {saved && notes && (
          <ListRow
            label={copy.notes}
            href={routePath(agentRoute(assistant.id, "capabilities", "memory"))}
            onClick={() => go("capabilities", "memory")}
          />
        )}
        <ToggleRow
          label={copy.enableReminders}
          sub={copy.remindersDescription}
          checked={draft.values.reminders}
          onChange={(on) => draft.set("reminders", on)}
        />
      </ListCard>
    </section>
  );
}

/** Web switches with today's availability rules and the search provider reference. */
// `images` is false while no ChatGPT login the agent can use creates images;
// `imagesRuntime` names the agent's runtime when only logins OpenClaw holds are signed
// in and the runtime needs one AgentPier holds (Hermes, runtime-capabilities.js).
export function WebGroup({
  draft,
  browser,
  images,
  imagesRuntime = "",
  creating = false,
  navigate,
}) {
  const id = useId();
  const crossLink = useCrossLink();
  const copy = assistantCopy.personal;
  const [search, setSearch] = useState(null);
  const [pdf, setPdf] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    // Unknown stays usable: the server decides when the agent starts.
    assistantApi
      .webSearch(controller.signal)
      .then(setSearch)
      .catch(() => {});
    assistantApi
      .pdfModel(controller.signal)
      .then(setPdf)
      .catch(() => {});
    return () => controller.abort();
  }, []);
  const missing = {
    browser: browser?.available === false ? copy.browserUnavailable : "",
    webSearch: search && search.ready === false ? copy.searchUnavailable : "",
    createImages: imagesRuntime
      ? copy.imagesRuntimeMove(imagesRuntime)
      : images === false
        ? copy.imagesUnavailable
        : "",
  };
  const provider = search?.provider
    ? (settingsCopy.searchProviders[search.provider] ?? search.provider)
    : unknownValue;
  const accounts = crossLink({
    view: "accounts",
    section: "services",
    item: "web-search",
  });
  const pdfAccounts = crossLink({
    view: "accounts",
    section: "services",
    item: "pdf-model",
  });
  return (
    <section aria-labelledby={id}>
      <GroupLabel id={id} hint={copy.webHint}>
        {copy.webGroup}
      </GroupLabel>
      <ListCard labelledBy={id}>
        {webCapabilityKeys.map((key) => {
          const [label, description] = names[key].map((name) =>
            typeof name === "function" ? name() : copy[name],
          );
          // A new agent has no stored profile yet: web tools are switched on after saving.
          const reason = creating ? copy.availableAfterSaving : missing[key];
          const on = !creating && draft.values[key] === true;
          return (
            <ToggleRow
              key={key}
              label={label}
              sub={reason || description}
              checked={on}
              // A switched-on capability can always be turned off.
              disabled={creating || (Boolean(reason) && !on)}
              onChange={(next) => draft.set(key, next)}
            />
          );
        })}
      </ListCard>
      {!creating && (
        <ReferenceRow
          title={settingsCopy.searchProvider(provider)}
          href={routePath(accounts)}
          onOpen={() => navigate(accounts)}
        />
      )}
      {!creating && (
        <ReferenceRow
          title={pdfCopy.reference(pdf?.modelId ?? (pdf ? pdfCopy.notSet : unknownValue))}
          href={routePath(pdfAccounts)}
          onOpen={() => navigate(pdfAccounts)}
        />
      )}
    </section>
  );
}

/**
 * Shell level: selected hint and warning visible, the other levels' hints behind ⓘ.
 * The levels are the ones the runtime view offers (`runtimeInfo`, the agent's by
 * default; shell-level.js): one that asks before every command adds "Every command",
 * and one without a qualified model review says why "Automatic review" is missing.
 */
export function ShellGroup({ assistant, draft, go, creating = false, runtimeInfo }) {
  const id = useId();
  const eligible = shellEligible(assistant);
  const info = runtimeInfo ?? assistant?.runtimeInfo;
  const levels = shellChoices(info);
  const texts = levels.includes("every") ? shellCopy.everyCommand : shellCopy;
  const reason = eligible
    ? ""
    : assistant?.archivedAt
      ? shellCopy.archived
      : shellCopy.temporary;
  const level = draft.values.shell;
  const listed = Boolean(assistant) && eligible && !creating;
  const entries = useCount(
    () =>
      assistantApi
        .shellAllowlist(assistant.id)
        .then((result) => (result.entries || []).length),
    listed,
    assistant?.id,
  );
  return (
    <section id="agent-shell" aria-labelledby={id}>
      <GroupLabel id={id} hint={shellCopy.intro}>
        {shellCopy.title}
      </GroupLabel>
      <ListCard labelledBy={id} disabled={!eligible}>
        {levels.map((value) => (
          <RadioRow
            key={value}
            name={`${id}-shell`}
            value={value}
            label={texts.levels[value]}
            sub={texts.levelHints[value]}
            checked={level === value}
            disabled={!eligible || draft.saving}
            onChange={(next) => draft.set("shell", next)}
          />
        ))}
        {reason && <p className="agent-row-note">{reason}</p>}
        {eligible && !levels.includes("review") && (
          <p className="agent-row-note">
            {shellCopy.reviewUnavailable(info?.name || info?.id)}
          </p>
        )}
        {listed && (
          <ListRow
            label={shellCopy.allowlist}
            value={entries ?? unknownValue}
            href={routePath(agentRoute(assistant.id, "capabilities", "allowlist"))}
            onClick={() => go("capabilities", "allowlist")}
          />
        )}
      </ListCard>
      {eligible &&
        (level === "off" ? (
          <p className="assistant-note">{shellCopy.offHint}</p>
        ) : (
          <p className="assistant-shell-warning">{shellCopy.warning}</p>
        ))}
      {/* OpenClaw runs a background command as a durable process (assistant-gateway.md). */}
      {eligible && level !== "off" && !levels.includes("every") && (
        <p className="assistant-note">{shellCopy.background}</p>
      )}
      {eligible && level === "review" && (
        <p className="assistant-shell-warning">{shellCopy.reviewWarning}</p>
      )}
      {eligible && assistant?.shellPending && (
        <p role="status" className="assistant-notice">
          {shellCopy.pending}
        </p>
      )}
    </section>
  );
}
