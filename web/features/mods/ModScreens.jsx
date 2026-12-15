import React, { lazy, Suspense } from "react";

const ModsPage = lazy(() => import("./ModsPage.jsx"));
const ModPage = lazy(() => import("../../lib/mods/ModPage.jsx"));

/**
 * The owner's two mod screens: the Mods page (`view` "mods", /mods) and a page a mod
 * registered (`view` "mod-page", /m/<id>/…).
 */
export default function ModScreens({ view, loadingText, ...props }) {
  const Screen = view === "mod-page" ? ModPage : ModsPage;
  return (
    <Suspense
      fallback={
        <p className="loading" role="status">
          {loadingText}
        </p>
      }
    >
      <Screen {...props} />
    </Suspense>
  );
}
