import React, { useMemo, useState } from "react";
import CommandPalette from "../components/CommandPalette.jsx";
import { getLanguage } from "../lib/i18n/index.js";
import { searchCopy as copy } from "../lib/i18n/messages/search.js";
import { buildSearchIndex } from "./search-entries.js";
import { modSearchEntries } from "../lib/mods/mod-search-entries.js";
import { useModItems } from "../lib/mods/registry.js";
import { searchEntries } from "./search-index.js";
import { workspaceEntries } from "../features/quick-open/workspace-entries.js";
import useQuickOpenSources from "../features/quick-open/useQuickOpenSources.js";
import { useAssignableDevices } from "../features/devices/useSessionDevices.js";
import useRuntimes from "../features/assistants/useRuntimes.js";
import useLiveTopic from "../lib/live/useLiveTopic.js";
import { validBrowsers } from "../features/browsers/browser-view.js";
import { paletteGroups, resultCount } from "../features/quick-open/palette-groups.jsx";

/**
 * The owner's ⌘K search (AGENTPIER-224), a `CommandPalette` over the owner's sessions,
 * projects, agents and chats, runs and pipelines, inbox, every page and setting, and
 * actions; recent results first. `choose(entry)` performs a result. With agents on it
 * follows the runtime list while open, so what a runtime registers is found.
 */
export default function SearchDialog({
  close,
  choose,
  opener = null,
  agents,
  conversations,
  agentsEnabled,
  sessionOpen = false,
  runOpen = false,
  offered = [],
  connections,
  workspace,
  views = [],
  recent,
  loading,
}) {
  const [query, setQuery] = useState("");
  const language = getLanguage();
  const sources = useQuickOpenSources();
  const { runtimes } = useRuntimes(agentsEnabled);
  // A session's and an agent's Android devices are offered only while this host has
  // devices.
  const devices = useAssignableDevices();
  const devicesAvailable = Boolean(devices);
  // Each browser and its live view, from the owner's browser list.
  const browserList = useLiveTopic("browsers").data;
  const browsers = validBrowsers(browserList) ? browserList.browsers : null;
  const modItems = useModItems("search");
  const modCommands = useModItems("command");
  const offeredKey = offered.join();
  const index = useMemo(
    () => [
      ...buildSearchIndex({
        agents,
        connections,
        agentsEnabled,
        sessionOpen,
        runOpen,
        offered: offeredKey ? offeredKey.split(",") : [],
        runtimes,
        devicesAvailable,
        devices: devices ?? [],
        browsers: browsers ?? [],
      }),
      ...workspaceEntries(
        {
          workspace,
          agents,
          conversations,
          repositories: connections?.repositories || [],
          projects: sources.projects,
          runs: sources.runs,
          activeRuns: sources.activeRuns,
          pipelines: sources.pipelines,
          profiles: sources.profiles,
          inbox: sources.inbox,
          views,
        },
        { agentsEnabled, devicesAvailable },
      ),
      ...modSearchEntries(modItems, modCommands),
    ],
    [
      agents,
      conversations,
      connections,
      agentsEnabled,
      devicesAvailable,
      devices,
      browsers,
      sessionOpen,
      runOpen,
      offeredKey,
      runtimes,
      workspace,
      views,
      sources,
      modItems,
      modCommands,
    ],
  );
  const found = useMemo(
    () => searchEntries(index, query, undefined, { recent }),
    [index, query, recent],
  );
  const groups = useMemo(() => paletteGroups(found, language), [found, language]);
  const count = resultCount(groups);
  return (
    <CommandPalette
      title={copy.title}
      close={close}
      opener={opener}
      query={query}
      onQueryChange={setQuery}
      groups={groups}
      onChoose={(item) => choose(item.entry)}
      inputLabel={copy.inputLabel}
      placeholder={copy.placeholder}
      resultsLabel={copy.resultsLabel}
      status={query.trim() ? copy.matches(count) : ""}
      loading={loading || sources.loading ? copy.loadingMore : ""}
      empty={{
        title: copy.noResults(query.trim()),
        hint: copy.noResultsHint,
        resetLabel: copy.reset,
      }}
      keys={[copy.keySelect, copy.keyOpen, copy.keyClose, copy.keyOldNames]}
    />
  );
}
