// A page and a sidebar component that throw while rendering.
export function activate(api) {
  function CrashingPage() {
    throw new Error("fixture page crashed");
  }
  api.routes.add({ path: "", component: CrashingPage, title: "Crashing page" });
  api.sidebar.add({ id: "crash", label: "Crashing page", path: "" });
}
