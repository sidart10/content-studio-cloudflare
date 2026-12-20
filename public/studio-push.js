// Notifications in Studio (#50): registers the service worker, adds a small bell control to the header to turn
// notifications on for this device, and opens the card a tapped notification points at (/?ping=<id>).
// Self-contained so the mobile redesign (#52) can move the control without touching the logic: it looks for
// [data-push-slot] first, then the header's first row.
(() => {
  "use strict";
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const RULES = "Quiet 22:00 to 08:00 Pacific, except a post that fails in the hour before it's due. At most one notification every 30 minutes; anything else waits and comes grouped.";
  let reg = null;

  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const device = () => {
    const ua = navigator.userAgent;
    const kind = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (ios && !/iPhone/.test(ua)) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : "Browser";
    return standalone ? `${kind} (Home Screen)` : `${kind} browser`;
  };
  async function api(path, init) {
    const res = await fetch(path, { credentials: "same-origin", redirect: "manual", ...init, headers: { Accept: "application/json", "Content-Type": "application/json", ...(init && init.headers) } });
    if (res.type === "opaqueredirect" || res.status === 0) throw new Error("Your sign-in ended. Reload Studio to sign in again.");
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.message || body.error || `HTTP ${res.status}`);
    return body;
  }
  const keyBytes = (b64) => { const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4)); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };
  const sameKey = (a, b) => { if (!a || a.byteLength !== b.length) return false; const x = new Uint8Array(a); return x.every((v, i) => v === b[i]); };

  async function current() { return reg ? reg.pushManager.getSubscription() : null; }

  async function turnOn() {
    const perm = await Notification.requestPermission(); // must run straight from the tap on iOS
    if (perm !== "granted") throw new Error(perm === "denied" ? "Notifications are blocked for Studio. Turn them on in Settings, Notifications, Studio." : "Notifications weren't allowed.");
    reg = reg || (await navigator.serviceWorker.ready);
    const { publicKey } = await api("/api/push/key");
    const key = keyBytes(publicKey);
    let sub = await current();
    if (sub && !sameKey(sub.options && sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api("/api/push/subscriptions", { method: "POST", body: JSON.stringify({ subscription: sub.toJSON(), device: device() }) });
  }
  async function turnOff() {
    const sub = await current();
    if (sub) { await api("/api/push/subscriptions", { method: "DELETE", body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {}); await sub.unsubscribe(); }
  }
  // Re-save on every open: the server drops a subscription the push service says is gone, and keys can rotate.
  async function refresh() {
    if (!reg || Notification.permission !== "granted") return;
    const sub = await current();
    if (!sub) return;
    try {
      const { publicKey } = await api("/api/push/key");
      if (!sameKey(sub.options && sub.options.applicationServerKey, keyBytes(publicKey))) { await turnOn(); return; }
      await api("/api/push/subscriptions", { method: "POST", body: JSON.stringify({ subscription: sub.toJSON(), device: device() }) });
    } catch (e) { console.warn("studio push refresh:", e.message); }
  }

  // ---------- the control
  const css = `
#cs-push-btn { margin-left: auto; background: none; border: 1px solid rgba(255,255,255,.18); color: inherit; border-radius: 999px; padding: 6px 10px; font: 600 12px/1 system-ui, -apple-system, sans-serif; letter-spacing: .04em; cursor: pointer; display: inline-flex; gap: 6px; align-items: center }
#cs-push-btn[data-on="1"] { border-color: #ff6a1a; color: #ff6a1a }
#cs-push-sheet, #cs-ping { position: fixed; inset: auto 0 0 0; z-index: 60; background: #161616; color: #f2f2f2; border-top: 1px solid rgba(255,255,255,.12); border-radius: 18px 18px 0 0; padding: 18px 16px calc(env(safe-area-inset-bottom, 0px) + 18px); font: 15px/1.45 system-ui, -apple-system, sans-serif; box-shadow: 0 -12px 40px rgba(0,0,0,.5); max-height: 80vh; overflow: auto }
#cs-push-sheet h3, #cs-ping h3 { margin: 0 0 8px; font-size: 17px }
#cs-push-sheet p, #cs-ping p { margin: 0 0 10px; color: #bdbdbd }
#cs-push-sheet .row, #cs-ping .row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px }
#cs-push-sheet button, #cs-ping button, #cs-ping a.go { font: 600 15px/1 system-ui, -apple-system, sans-serif; padding: 12px 16px; border-radius: 12px; border: 0; background: #2a2a2a; color: #f2f2f2; cursor: pointer; text-decoration: none }
#cs-push-sheet button.primary, #cs-ping a.go { background: #ff6a1a; color: #111 }
#cs-ping .cs-item { padding: 12px 0; border-top: 1px solid rgba(255,255,255,.08) } #cs-ping .cs-item:first-of-type { border-top: 0 }
#cs-ping .cs-when { font-size: 12px; color: #8f8f8f; letter-spacing: .04em; text-transform: uppercase }
@media (min-width: 761px) { #cs-push-sheet, #cs-ping { left: auto; right: 24px; bottom: 24px; width: 420px; border-radius: 18px; border: 1px solid rgba(255,255,255,.12) } }`;
  function addStyle() { if (document.getElementById("cs-push-css")) return; const s = document.createElement("style"); s.id = "cs-push-css"; s.textContent = css; document.head.append(s); }

  async function paintButton() {
    const btn = document.getElementById("cs-push-btn");
    if (!btn) return;
    const on = supported && Notification.permission === "granted" && !!(await current());
    btn.dataset.on = on ? "1" : "0";
    btn.innerHTML = `<span aria-hidden="true">${on ? "●" : "○"}</span>${on ? "Alerts on" : "Alerts"}`;
    btn.setAttribute("aria-label", on ? "Notifications are on for this device" : "Turn on notifications");
  }
  function closeSheet() { const s = document.getElementById("cs-push-sheet"); if (s) s.remove(); }
  async function openSheet() {
    closeSheet();
    const s = document.createElement("div");
    s.id = "cs-push-sheet"; s.setAttribute("role", "dialog"); s.setAttribute("aria-label", "Notifications");
    let html, on = false;
    if (ios && !standalone) html = `<h3>Add Studio to your Home Screen first</h3><p>On iPhone, notifications work only in the installed app. In Safari tap Share, then Add to Home Screen, open Studio from your Home Screen and come back here.</p>`;
    else if (!supported) html = `<h3>No notifications here</h3><p>This browser can't get notifications from Studio.</p>`;
    else if (Notification.permission === "denied") html = `<h3>Notifications are blocked</h3><p>Turn them on in Settings, Notifications, Studio, then come back here.</p>`;
    else { on = Notification.permission === "granted" && !!(await current()); html = on ? `<h3>Notifications are on</h3><p>This device gets a ping when a card needs you, a cut is ready, or something broke.</p>` : `<h3>Turn on notifications</h3><p>Studio pings this device only when a card needs you, a cut is ready, or something broke.</p>`; }
    s.innerHTML = `${html}<p>${esc(RULES)}</p><div class="msg" aria-live="polite"></div><div class="row">${
      supported && (!ios || standalone) && Notification.permission !== "denied" ? (on ? `<button data-act="test" class="primary">Send a test</button><button data-act="off">Turn off</button>` : `<button data-act="on" class="primary">Turn on</button>`) : ""
    }<button data-act="close">Close</button></div>`;
    document.body.append(s);
    const msg = s.querySelector(".msg");
    s.onclick = async (e) => {
      const act = e.target.closest("button")?.dataset.act;
      if (!act) return;
      if (act === "close") return closeSheet();
      msg.textContent = act === "on" ? "Turning on…" : act === "off" ? "Turning off…" : "Sending…";
      try {
        if (act === "on") { await turnOn(); await openSheet(); document.querySelector("#cs-push-sheet .msg").textContent = "On. Send a test to check."; }
        else if (act === "off") { await turnOff(); await openSheet(); }
        else { const r = await api("/api/push/test", { method: "POST", body: "{}" }); msg.textContent = r.delivered ? `Sent to ${r.delivered} device${r.delivered > 1 ? "s" : ""}. It should arrive in a few seconds.` : "No device took it. Turn notifications off and on again."; }
      } catch (err) { msg.textContent = err.message || String(err); }
      paintButton();
    };
  }
  function mount() {
    addStyle();
    if (document.getElementById("cs-push-btn")) return;
    const slot = document.querySelector("[data-push-slot]") || document.querySelector(".shell .row1") || document.body;
    const btn = document.createElement("button");
    btn.id = "cs-push-btn"; btn.type = "button";
    btn.onclick = openSheet;
    slot.append(btn);
    paintButton();
  }

  // ---------- a tapped notification: show its pings, each with a link to its card
  const when = (t) => { try { return new Date(t).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }); } catch (e) { return ""; } };
  async function openPing(id) {
    // The new app lists every ping of a grouped notification on its own screen, so opening one and coming Back
    // keeps the rest (2026-11-28). The classic page keeps the sheet.
    if (window.STUDIO_OWN_CHROME) {
      try { const u = new URL(location.href); if (u.searchParams.has("ping")) { u.searchParams.delete("ping"); history.replaceState(null, "", u.pathname + u.search + u.hash); } } catch (e) {}
      location.hash = `#/alerts?n=${encodeURIComponent(id)}`;
      return;
    }
    addStyle();
    const old = document.getElementById("cs-ping"); if (old) old.remove();
    const box = document.createElement("div");
    box.id = "cs-ping"; box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Notification");
    box.innerHTML = `<p>Loading…</p>`;
    document.body.append(box);
    const close = () => { box.remove(); try { const u = new URL(location.href); u.searchParams.delete("ping"); history.replaceState(null, "", u.pathname + u.search + u.hash); } catch (e) {} };
    try {
      const n = await api(`/api/push/notifications/${encodeURIComponent(id)}`);
      box.innerHTML = `<h3>${esc(n.title)}</h3>${n.pings.map((p) => `<div class="cs-item"><div class="cs-when">${esc(when(p.created_at))}${p.due_at ? ` · due ${esc(when(p.due_at))}` : ""}</div><h3>${esc(p.title)}</h3>${p.body ? `<p>${esc(p.body)}</p>` : ""}${p.url ? `<a class="go" href="${esc(p.url)}" data-go>Open</a>` : ""}</div>`).join("")}<div class="row"><button data-close>Close</button></div>`;
    } catch (e) {
      box.innerHTML = `<h3>Couldn't open this notification</h3><p>${esc(e.message)}</p><div class="row"><button data-close>Close</button></div>`;
    }
    box.onclick = (e) => {
      if (e.target.closest("[data-close]")) close();
      const go = e.target.closest("[data-go]");
      if (go) { e.preventDefault(); close(); goTo(go.getAttribute("href")); }
    };
  }
  function goTo(href) {
    const u = new URL(href, location.origin);
    if (u.origin !== location.origin) return;
    // Same page: set the hash itself (#/inbox?card=x, #calendar), so the app's router sees the view and its card.
    // showTab(hash.slice(1)) turned "#/inbox?card=x" into "#//inbox?card=x" and the card never opened (2026-11-27).
    if (u.pathname === location.pathname && u.hash && !u.searchParams.has("ping")) {
      if (location.hash === u.hash) dispatchEvent(new HashChangeEvent("hashchange")); else location.hash = u.hash;
      return;
    }
    location.assign(u.pathname + u.search + u.hash);
  }
  function handleUrl(href) {
    const u = new URL(href, location.origin);
    const id = u.searchParams.get("ping");
    if (id && id !== "test") openPing(id); else if (u.hash) goTo(u.pathname + u.hash);
  }

  if (supported) {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).then((r) => { reg = r; paintButton(); refresh(); }, (e) => console.warn("studio sw:", e.message));
    navigator.serviceWorker.addEventListener("message", (e) => { if (e.data && e.data.type === "studio-open") handleUrl(e.data.url); });
  }
  const start = () => { mount(); const id = new URLSearchParams(location.search).get("ping"); if (id && id !== "test") openPing(id); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  window.studioPush = { openPing, openSheet };
})();
