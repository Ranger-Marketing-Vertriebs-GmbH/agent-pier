import React from "react";
import Button from "../../components/Button.jsx";
import SettingsShell from "../../components/SettingsShell.jsx";
import { modsCopy as copy } from "../i18n/messages/mods.js";
import useLanguage from "../i18n/useLanguage.js";
import { recordOnce } from "./record-once.js";
import { modText } from "./mod-text.js";
import { modsOff } from "./mods-off.js";
import { modRegistry, useModItems, useModsSynced } from "./registry.js";
import "./mod-page.css";

// Catches what a mod's component throws while rendering (or in an effect it owns), so the
// app stays up. The failure goes to the registry, where the Mods page shows it. A new
// component (the mod was updated) clears the failure and renders again.
class PageBoundary extends React.Component {
  state = { error: null, component: this.props.component };

  static getDerivedStateFromProps(props, state) {
    return props.component === state.component
      ? null
      : { error: null, component: props.component };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    recordOnce(this, modRegistry, this.props.modId, this.props.where, error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="mod-page-state" role="alert">
        <h2>{copy.page.failedTitle}</h2>
        <p>{copy.page.failed(this.props.modName)}</p>
        <p className="mod-page-detail">
          {error instanceof Error ? error.message : String(error)}
        </p>
      </div>
    );
  }
}

/**
 * A page a mod registered (/m/<id>/<page…>), owner only. `route` is
 * `{ view: "mod-page", modId, page }`. The mod's component gets `{ path, navigate }`;
 * `navigate(path)` goes to another page of the same mod, like `api.navigate`. A mod that
 * is off, does not run or has no such page shows the not-available state; until the
 * loader finished its first sync the page waits instead of flashing it.
 */
export default function ModPage({ route, navigate, openNavigation, navigationOpen }) {
  const language = useLanguage();
  const routes = useModItems("route");
  const synced = useModsSynced();
  const { modId, page = "" } = route;
  const item = modsOff()
    ? null
    : routes.find((entry) => entry.modId === modId && entry.path === page);
  const shell = (title, content) => (
    <SettingsShell
      className="mod-page-shell"
      title={title}
      leading="menu"
      onLeading={openNavigation}
      navigationOpen={navigationOpen}
    >
      {content}
    </SettingsShell>
  );
  if (!item && !synced && !modsOff())
    return shell(
      copy.title,
      <p className="loading" role="status">
        {copy.loading}
      </p>,
    );
  if (!item)
    return shell(
      copy.page.notAvailableTitle,
      <div className="mod-page-state" role="status">
        <p>{copy.page.notAvailable}</p>
        <Button onClick={() => navigate({ view: "mods" })}>{copy.page.toMods}</Button>
      </div>,
    );
  const Component = item.component;
  const modNavigate = (path) =>
    navigate({ view: "mod-page", modId, page: typeof path === "string" ? path : "" });
  return shell(
    modText(item.title, language) || item.modName,
    <PageBoundary
      key={item.id}
      component={Component}
      modId={modId}
      modName={item.modName}
      where={`page ${page || "/"}`}
    >
      <Component path={page} navigate={modNavigate} />
    </PageBoundary>,
  );
}
