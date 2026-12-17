import { getLanguage, subscribeLanguage } from "../../lib/i18n/index.js";
export async function getWorkerRegistration({ create = false } = {}) {
  if (!globalThis.isSecureContext || !("serviceWorker" in navigator)) return null;
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (existing || !create) return existing;
  const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  if (registration.active) return registration;
  return navigator.serviceWorker.ready;
}
const workerCheckMs = 60 * 60 * 1000;
export function registerPublicWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const synchronize = () => {
    getWorkerRegistration({ create: true })
      .then((registration) =>
        registration?.active?.postMessage({
          type: "agentpier-language",
          language: getLanguage(),
        }),
      )
      .catch(() => {});
  };
  subscribeLanguage(synchronize);
  navigator.serviceWorker.addEventListener("controllerchange", synchronize);
  synchronize();
  // The browser looks for a newer worker when a page loads. An installed app that only
  // comes back from the background loads none, so it asks then, at most once an hour.
  let checkedAt = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || Date.now() - checkedAt < workerCheckMs)
      return;
    checkedAt = Date.now();
    getWorkerRegistration()
      .then((registration) => registration?.update())
      .catch(() => {});
  });
}
