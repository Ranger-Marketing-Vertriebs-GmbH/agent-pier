import React, { useId } from "react";
import Icon from "./Icon.jsx";
// `list` replaces the default caption and item buttons with a page's own list (the
// projects page); the `nav` landmark and the phone list/detail switch stay.
// `groups` (`{ id, label, items }`, empty ones left out by the caller) shows the items
// under a caption per group instead of one caption over `items` (the Mods page).
export default function ListDetail({
  listLabel,
  count,
  items,
  groups,
  selectedId,
  onSelect,
  renderItem,
  list,
  detail,
  mobileBackLabel,
  disabled = false,
  className = "",
}) {
  const showDetail = selectedId !== "";
  const groupId = useId();
  const buttons = (entries) =>
    entries.map((item) => (
      <button
        key={item.id}
        type="button"
        className={item.id === selectedId ? "selected" : ""}
        aria-current={item.id === selectedId ? "true" : undefined}
        disabled={disabled}
        onClick={() => onSelect(item.id)}
      >
        {renderItem(item)}
      </button>
    ));
  return (
    <div
      className={["list-detail", showDetail ? "has-detail" : "", className]
        .filter(Boolean)
        .join(" ")}
    >
      <nav className="list-detail-list" aria-label={listLabel}>
        {list ??
          (groups ? (
            groups.map((group) => (
              <div
                key={group.id}
                className="list-detail-group"
                role="group"
                aria-labelledby={`${groupId}-${group.id}`}
              >
                <p className="list-detail-caps" id={`${groupId}-${group.id}`}>
                  {group.label}
                  {` · ${group.items.length}`}
                </p>
                <div className="list-detail-items">{buttons(group.items)}</div>
              </div>
            ))
          ) : (
            <>
              <p className="list-detail-caps" aria-hidden="true">
                {listLabel}
                {typeof count === "number" ? ` · ${count}` : ""}
              </p>
              <div className="list-detail-items">{buttons(items)}</div>
            </>
          ))}
      </nav>
      <div className="list-detail-detail">
        {mobileBackLabel && (
          <button type="button" className="list-detail-back" onClick={() => onSelect("")}>
            <Icon name="back" size={16} />
            {mobileBackLabel}
          </button>
        )}
        {detail}
      </div>
    </div>
  );
}
