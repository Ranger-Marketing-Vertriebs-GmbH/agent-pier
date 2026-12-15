// Registers a menu entry, then fails: the entry must be removed again.
export function activate(api) {
  api.sidebar.add({ id: "broken", label: "Broken fixture", path: "" });
  throw new Error("fixture activate failed");
}
