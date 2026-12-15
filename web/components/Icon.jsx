import React, { useSyncExternalStore } from "react";
import { iconPath, iconsVersion, subscribeIcons } from "../lib/mods/icons.js";
import { iconPaths as paths } from "./icon-paths.js";

// Every icon name, for the component gallery (Settings › Development › Components).
export const iconNames = Object.keys(paths);

export default function Icon({ name, size = 18, fill = false, ...props }) {
  // Mods may replace an icon (api.icons.replace); the snapshot changes only then.
  useSyncExternalStore(subscribeIcons, iconsVersion, iconsVersion);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d={iconPath(name, paths[name] || paths.terminal)} />
    </svg>
  );
}
