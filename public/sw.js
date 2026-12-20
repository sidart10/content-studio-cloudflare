// Studio's service worker: shows pushed notifications and opens the right card when one is tapped (#50).
// It caches nothing and handles no fetches, so every page and API call still goes through Cloudflare Access.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch (e) { msg = {}; }
  const url = typeof msg.url === "string" && msg.url.startsWith("/") && !msg.url.startsWith("//") ? msg.url : "/";
  // iOS revokes the subscription if a push shows nothing, so always show something.
  event.waitUntil(self.registration.showNotification(msg.title || "Studio", {
    body: msg.body || "",
    tag: msg.id || "studio",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url, id: msg.id || null },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil((async () => {
    // Studio open in the background (2026-11-27: taps did nothing): iOS can refuse focus(), which used to end this
    // handler before the app heard about the tap. Load the ping's page in that window instead, and fall back to
    // telling the page, then to a new window, so a tap always lands.
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (win) {
      try { await win.focus(); } catch (e) { /* iOS: not allowed here; navigating still works */ }
      try { if (typeof win.navigate === "function" && (await win.navigate(url))) return; } catch (e) { /* uncontrolled */ }
      try { win.postMessage({ type: "studio-open", url }); return; } catch (e) { /* gone */ }
    }
    await self.clients.openWindow(url);
  })());
});

// Browsers that rotate a subscription tell the worker; save the new one. (iOS doesn't today; the app re-saves on open.)
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const key = await fetch("/api/push/key", { credentials: "same-origin" }).then((r) => r.json());
    const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key.publicKey });
    await fetch("/api/push/subscriptions", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: sub.toJSON(), device: "renewed" }),
    });
  })().catch(() => {}));
});
