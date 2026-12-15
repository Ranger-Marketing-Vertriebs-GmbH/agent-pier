import React from "react";

const variants = new Set(["primary", "secondary", "danger", "destructive"]);

const warned = new Set();
const warnOnce = (variant) => {
  if (warned.has(variant)) return;
  warned.add(variant);
  console.warn(`Button: unknown variant "${variant}", shown as secondary`);
};

// A native <button> with the guide's classes (docs/ui-guide.md, Buttons and icons):
// `variant` primary, secondary (default), danger or destructive; `compact` for dense
// rows and toolbars on desktop. Other props go to the button.
export default function Button({
  variant = "secondary",
  compact = false,
  className = "",
  type = "button",
  ...props
}) {
  const known = variants.has(variant);
  if (!known && import.meta.env?.DEV) warnOnce(variant);
  const shown = known ? variant : "secondary";
  return (
    <button
      type={type}
      {...props}
      className={["button", shown, compact ? "compact" : "", className]
        .filter(Boolean)
        .join(" ")}
    />
  );
}
