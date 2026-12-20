// Notifications: every ping of the last days, grouped by the notification it went out in, newest first. A tapped
// notification opens here (#/alerts?n=<notification id>) with its group on top, so when several pings share one
// notification, opening one and coming Back still shows the rest (the creator, 2026-11-28). Pings the creator has opened are ticked
// on this device. Data: GET /api/push/recent (owner only).
import { $$, esc, icon, registerView, registerMoreRow, rerender } from "../app.js";

let pings = null, failed = "", loading = false, focus = null, lastN = null;
const SEEN = "studio.alerts.seen";
const seen = () => { try { return new Set(JSON.parse(localStorage.getItem(SEEN) || "[]")); } catch (e) { return new Set(); } };
const markSeen = (id) => { try { const s = seen(); s.add(id); localStorage.setItem(SEEN, JSON.stringify([...s].slice(-400))); } catch (e) {} };
const when = (t) => { try { return new Date(t).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) { return ""; } };

async function load(force) {
  if (loading || (pings && !force)) return;
  loading = true;
  try {
    const r = await fetch("/api/push/recent", { credentials: "same-origin" });
    if (!r.ok) throw new Error(`Studio answered ${r.status}`);
    pings = (await r.json()).pings || []; failed = "";
  } catch (e) { failed = e.message || String(e); }
  loading = false;
  rerender();
}

function render(params) {
  focus = params.get("n") || focus;
  if (!pings) { load(); return `<div class="large"><h1>Notifications</h1></div>${failed ? `<div class="empty"><p>Couldn't load them: ${esc(failed)}</p></div>` : `<div class="cards"><div class="skeleton"></div></div>`}`; }
  const s = seen();
  const groups = new Map();
  for (const p of pings) { const k = p.notification_id || p.id; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  const order = [...groups.keys()];
  if (focus && groups.has(focus)) order.splice(order.indexOf(focus), 1), order.unshift(focus);
  const left = pings.filter((p) => !s.has(p.id)).length;
  return `<div class="large"><h1>Notifications</h1></div>
    <p class="label" style="font-weight:400;margin:0 0 var(--s4)">${pings.length ? `${left ? `${left} not opened yet. ` : ""}Tap one to open its card; Back brings you here.` : ""}</p>
    ${!pings.length ? `<div class="empty">${icon("bell")}<p>No notifications yet.</p></div>` : order.map((k) => {
      const g = groups.get(k);
      return `<section style="margin:0 0 var(--s5)"><h2 class="label" style="margin:0 0 var(--s2)">${k === focus ? "Just opened · " : ""}${esc(when(g[0].sent_at || g[0].created_at))}${g.length > 1 ? ` · ${g.length} together` : ""}</h2>
        <div class="group" style="--row-inset:16px">${g.map((p) => `<button class="row tap" data-ping="${esc(p.id)}" data-url="${esc(p.url || "")}">
          <span class="v" style="min-width:1.2em" aria-label="${s.has(p.id) ? "Opened" : "Not opened"}">${s.has(p.id) ? "✓" : "●"}</span>
          <span class="main"><span class="t wrap">${esc(p.title)}</span>${p.body ? `<span class="s wrap">${esc(p.body)}</span>` : ""}</span>${p.url ? icon("chevR", "chev") : ""}</button>`).join("")}</div></section>`;
    }).join("")}`;
}

function mount(root, params) {
  const n = params.get("n");
  if (n && n !== lastN) { // once per tapped notification: mark it opened, and reload in case it carries new pings
    lastN = n;
    fetch(`/api/push/notifications/${encodeURIComponent(n)}`, { credentials: "same-origin" }).catch(() => {});
    if (pings) load(true);
  }
  $$("[data-ping]", root).forEach((b) => b.onclick = () => {
    markSeen(b.dataset.ping);
    const url = b.dataset.url;
    if (!url) return rerender();
    const u = new URL(url, location.origin);
    if (u.origin !== location.origin) return;
    if (u.hash) location.hash = u.hash; else location.assign(u.pathname + u.search);
  });
}

registerView({ id: "alerts", title: "Notifications", parent: "more", render, mount,
  lead: () => `<button class="gbtn icon" data-back aria-label="Back">${icon("chevL")}</button>`,
  mountBar: (bar) => { const b = bar.querySelector("[data-back]"); if (b) b.onclick = () => window.studioBack("#/more"); } });

registerMoreRow({ id: "notifications", group: "Settings", title: "Notifications", icon: "bell", tint: "#e5470f", href: "#/alerts",
  subtitle: "Every ping of the last days, grouped as they arrived" });
