// Studio app shell: data, routing, tab bar, top bar, bottom sheets, toasts.
// Views are modules under ./views that call `registerView`. A view with `tab` gets a place in the tab bar; others
// (settings, sub-pages) open by route. #43 (Make) replaces views/make.js; #50 adds its settings through `registerView`
// or `registerMoreRow`. Data comes from studio-db.js (window.claude.use("db")), which polls /api/changes.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const num = (n) => n == null ? "–" : n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 10000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, "") + "K" : Math.round(n).toLocaleString();
export const safeId = (id) => String(id).replace(/[^A-Za-z0-9_\-.~:@+]/g, "-").slice(0, 200);
export const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const fmtDate = (k, opts = { month: "short", day: "numeric" }) => k ? new Date(k + "T12:00:00").toLocaleDateString(undefined, opts) : "";
export const fmtTime = (t) => { const [h, m] = String(t || "").split(":").map(Number); return isNaN(h) ? "" : `${(h % 12) || 12}${m ? ":" + String(m).padStart(2, "0") : ""} ${h < 12 ? "AM" : "PM"}` };
export const ago = (s) => s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;

export const PLAT = {
  youtube: ["YouTube", "var(--p-youtube)"], "youtube-shorts": ["YouTube Shorts", "var(--p-shorts)"], x: ["X", "var(--p-x)"],
  linkedin: ["LinkedIn", "var(--p-linkedin)"], instagram: ["Instagram", "var(--p-instagram)"], tiktok: ["TikTok", "var(--p-tiktok)"], threads: ["Threads", "var(--p-threads)"],
};
export const platName = (p) => (PLAT[p] || [p])[0];
export const platDot = (p) => `<i class="dot" style="background:${(PLAT[p] || [])[1] || "var(--label-3)"}" aria-hidden="true"></i>`;
export const plat = (p) => `<span class="plat">${platDot(p)}${esc(platName(p))}</span>`;
export const firstImg = (p) => (p?.slides || []).find((s) => s.url)?.url || p?.media?.url || null;

/* ---------- Icons: authored SVG, 1.8 stroke, rounded, drawn on a 24 grid (filled for the selected tab) */
const P = {
  inbox: '<path d="M3.5 13.5 6 5.8A2 2 0 0 1 7.9 4.5h8.2A2 2 0 0 1 18 5.8l2.5 7.7V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M3.5 13.5h4.6l1.3 2.4h5.2l1.3-2.4h4.6"/>',
  inboxF: '<path fill="currentColor" stroke="none" d="M7.9 3.8h8.2a2.7 2.7 0 0 1 2.6 1.9l2.5 7.6V18a2.7 2.7 0 0 1-2.7 2.7h-13A2.7 2.7 0 0 1 2.8 18v-4.7l2.5-7.6a2.7 2.7 0 0 1 2.6-1.9Zm-2.5 9h3.1a.8.8 0 0 1 .7.4l1.1 2h5.4l1.1-2a.8.8 0 0 1 .7-.4h3.1l-2.1-6.6a1.1 1.1 0 0 0-1-.8H7.9a1.1 1.1 0 0 0-1 .8z"/>',
  make: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="m10 9.2 4.8 2.8-4.8 2.8z"/>',
  makeF: '<path fill="currentColor" stroke="none" d="M6 4.2h12A3.3 3.3 0 0 1 21.3 7.5v9A3.3 3.3 0 0 1 18 19.8H6a3.3 3.3 0 0 1-3.3-3.3v-9A3.3 3.3 0 0 1 6 4.2Zm3.4 4.4v6.8a.6.6 0 0 0 .9.5l5.9-3.4a.6.6 0 0 0 0-1l-5.9-3.4a.6.6 0 0 0-.9.5Z"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  calendarF: '<path fill="currentColor" stroke="none" d="M8 2.3a.8.8 0 0 1 .8.8v1.2h6.4V3.1a.8.8 0 0 1 1.6 0v1.2H18a3.3 3.3 0 0 1 3.3 3.3V9H2.7V7.6A3.3 3.3 0 0 1 6 4.3h1.2V3.1a.8.8 0 0 1 .8-.8ZM2.7 10.6h18.6V18A3.3 3.3 0 0 1 18 21.3H6A3.3 3.3 0 0 1 2.7 18Z"/>',
  chart: '<path d="M4 20h16"/><rect x="5.5" y="11" width="3" height="6.5" rx="1"/><rect x="10.5" y="6.5" width="3" height="11" rx="1"/><rect x="15.5" y="9" width="3" height="8.5" rx="1"/>',
  chartF: '<g fill="currentColor" stroke="none"><rect x="4.8" y="10.3" width="4.2" height="8" rx="1.4"/><rect x="9.9" y="5.6" width="4.2" height="12.7" rx="1.4"/><rect x="15" y="8.3" width="4.2" height="10" rx="1.4"/><rect x="3.2" y="19.2" width="17.6" height="1.6" rx=".8"/></g>',
  more: '<circle cx="12" cy="12" r="8.5"/><circle cx="8" cy="12" r=".6" fill="currentColor"/><circle cx="12" cy="12" r=".6" fill="currentColor"/><circle cx="16" cy="12" r=".6" fill="currentColor"/>',
  moreF: '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M12 2.7a9.3 9.3 0 1 1 0 18.6 9.3 9.3 0 0 1 0-18.6ZM8 10.7a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6Zm4 0a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6Zm4 0a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6Z"/>',
  chevR: '<path d="m9 5 7 7-7 7"/>', chevL: '<path d="m15 5-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  warn: '<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.2M12 17.2v.1"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  send: '<path d="M20.5 3.5 3.5 10.5l7 3 3 7z"/><path d="m10.5 13.5 4-4"/>',
  bulb: '<path d="M9 17.5h6M10 20.5h4M12 3.5a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2v1.2h5.2v-1.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3.5Z"/>',
  lane: '<path d="M4 7h16M4 12h11M4 17h6"/>',
  scissors: '<circle cx="6.5" cy="7" r="2.5"/><circle cx="6.5" cy="17" r="2.5"/><path d="M8.6 8.4 19.5 17.5M8.6 15.6 19.5 6.5"/>',
  hand: '<path d="M12 21a7 7 0 0 1-7-7V9.5a1.5 1.5 0 0 1 3 0V12V5.5a1.5 1.5 0 0 1 3 0V11V4.5a1.5 1.5 0 0 1 3 0V11V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-5 7"/>',
  trophy: '<path d="M8 4.5h8v5a4 4 0 0 1-8 0zM8 6.5H5a3 3 0 0 0 3 4M16 6.5h3a3 3 0 0 1-3 4M12 13.5v3.5M8.5 20h7M9.5 17h5v3h-5z"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><rect x="13" y="13" width="7" height="7" rx="1.8"/>',
  gridF: '<g fill="currentColor" stroke="none"><rect x="3.2" y="3.2" width="8.2" height="8.2" rx="2"/><rect x="12.6" y="3.2" width="8.2" height="8.2" rx="2"/><rect x="3.2" y="12.6" width="8.2" height="8.2" rx="2"/><rect x="12.6" y="12.6" width="8.2" height="8.2" rx="2"/></g>',
  list: '<path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.8" cy="6.5" r="1" fill="currentColor"/><circle cx="4.8" cy="12" r="1" fill="currentColor"/><circle cx="4.8" cy="17.5" r="1" fill="currentColor"/>',
  play: '<circle cx="12" cy="12" r="8.5"/><path d="m10.2 8.8 5 3.2-5 3.2z"/>',
  table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M9.5 9.5v10"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  up: '<path d="m6 14 6-6 6 6"/>',
  agent: '<path d="M12 3.5l1.9 4.6 4.6 1.9-4.6 1.9L12 16.5l-1.9-4.6L5.5 10l4.6-1.9z"/><path d="M18.5 15.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z"/>',
  agentF: '<path fill="currentColor" d="M12 3.5l1.9 4.6 4.6 1.9-4.6 1.9L12 16.5l-1.9-4.6L5.5 10l4.6-1.9z"/><path fill="currentColor" d="M18.5 15.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z"/>',
  undo: '<path d="M8.5 5 4 9.5 8.5 14"/><path d="M4 9.5h10a5.5 5.5 0 0 1 0 11h-3"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  mac: '<rect x="4.5" y="5" width="15" height="10.5" rx="2"/><path d="M2.5 19h19"/>',
  flask: '<path d="M9.5 3.5h5M10.5 3.5v6L5.2 18a1.7 1.7 0 0 0 1.5 2.5h10.6a1.7 1.7 0 0 0 1.5-2.5L13.5 9.5v-6"/><path d="M8 14.5h8"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M14.6 9.4c-.5-.9-1.5-1.4-2.6-1.4-1.6 0-2.8.9-2.8 2.1 0 2.7 5.6 1.2 5.6 3.9 0 1.2-1.2 2.1-2.8 2.1-1.2 0-2.3-.6-2.8-1.5M12 6.3V8M12 16.1v1.6"/>',
  graph: '<circle cx="12" cy="5.5" r="2.2"/><circle cx="5.5" cy="17.5" r="2.2"/><circle cx="18.5" cy="17.5" r="2.2"/><circle cx="12" cy="12.5" r="1.6"/><path d="M12 7.7v3.2M10.7 13.4l-3.6 2.8M13.3 13.4l3.6 2.8"/>',
  week: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4M7.5 14h9M7.5 17h5"/>',
};
export const icon = (k, cls = "") => `<svg viewBox="0 0 24 24" class="${cls}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[k] || ""}</svg>`;

/* ---------- Data: a live copy of every collection the app reads */
export const S = { loaded: false, col: {}, fresh: null, signedOut: false, lastOk: 0 };
export const docs = (c) => S.col[c] || {};
export const list = (c) => Object.entries(S.col[c] || {}).map(([id, body]) => ({ id, ...body }));
export const doc = (c, id) => (S.col[c] || {})[id] || null;
let db = null;
const READ = ["ideas", "topics", "decisions", "slate", "lanes", "pieces", "projects", "posted", "postqueue", "requests", "meta", "inbox", "approvals", "perf", "make", "cuts", "cutnotes", "macjobs", "graph"];

/** Write one of the creator's own documents (decisions, lanes, posted, postqueue, requests, approvals). */
export async function save(collection, id, body) {
  if (!db) throw new Error("Studio's data hasn't loaded yet");
  await db.collection(collection).doc(id).set(body);
  (S.col[collection] = S.col[collection] || {})[id] = body;
  rerender();
}

/* ---------- Views and routing (#/inbox, #/calendar?d=2026-11-22) */
const views = new Map();
const moreRows = [];
export function registerView(v) { views.set(v.id, v); }
/** A row on the More tab: { id, title, subtitle?, icon, tint, href | open() } */
export function registerMoreRow(row) { moreRows.push(row); }
export const getMoreRows = () => moreRows;

export const FEATURES = { agentsBoard: false };
export const isAgentsBoardEnabled = () => Boolean(FEATURES.agentsBoard);
export function setFeatures(next = {}) {
  FEATURES.agentsBoard = Boolean(next && next.agentsBoard);
  if (typeof window !== "undefined") window.STUDIO_FEATURES = { ...FEATURES };
}

// Four tabs (2026-12-18, the creator: "board and inbox should have two separate tabs"): the board of videos, the Inbox
// (everything that waits on him), what goes out when, and how it did. Ideas, the agent, alerts and settings are
// reached from the menu button in the top bar.
// Five when ENABLE_AGENTS_BOARD === "1": Agents (the content board's tasks and who did what) is its own tab.
const TAB_ORDER_BASE = ["make", "inbox", "team", "calendar", "performance"];
export const getTabOrder = (agentsBoard = FEATURES.agentsBoard) =>
  agentsBoard ? [...TAB_ORDER_BASE] : TAB_ORDER_BASE.filter((id) => id !== "team");
const HOME = "make";
// Links from the classic page and from notifications (#50) use the old tab names (/#calendar, /#production).
const ALIAS = { production: "make", published: "performance", analytics: "performance", picked: "ideas" };
export function resolveRoute(hash = location.hash, agentsBoard = FEATURES.agentsBoard) {
  const h = String(hash || "").replace(/^#\/*/, "");
  const [path, q] = h.split("?");
  const raw = ALIAS[path] || path || HOME;
  const id = raw === "team" && !agentsBoard ? HOME : raw;
  return { id, params: new URLSearchParams(q || "") };
}
export function route() { return resolveRoute(location.hash, FEATURES.agentsBoard); }
window.showTab = (t) => go(ALIAS[t] || t);
export function go(id, params) {
  const target = id === "team" && !isAgentsBoardEnabled() ? HOME : id;
  const q = params ? "?" + new URLSearchParams(params) : "";
  if (location.hash !== `#/${target}${q}`) location.hash = `#/${target}${q}`;
  else render();
}

/* ---------- In-app back: a back button returns to the screen the creator came from (an Inbox card, a Calendar day, a tab),
   not to its own section's list. The trail is this visit's screens; a fresh open falls back to the section. */
const trail = [];
function track() {
  const h = location.hash || "#/" + HOME;
  if (trail.length > 1 && trail[trail.length - 2] === h) trail.pop();
  else if (trail[trail.length - 1] !== h) trail.push(h);
}
export function back(fallback) { if (trail.length > 1) history.back(); else location.replace(fallback); }
/** The name of the screen a back button returns to, or `fallbackLabel` when there is none in this visit. */
export function backLabel(fallbackLabel) {
  const prev = trail[trail.length - 2];
  if (!prev) return fallbackLabel;
  const h = prev.replace(/^#\/*/, ""), [path, q] = h.split("?");
  const id = ALIAS[path] || path || HOME;
  if (id === "make" && !new URLSearchParams(q || "").get("project")) return fallbackLabel;
  return views.get(id)?.title || fallbackLabel;
}
window.studioBack = back;
window.studioBackLabel = backLabel;

let current = null;
function render(fromData = false) {
  track();
  const r = route();
  const v = views.get(r.id) || views.get(HOME);
  const main = $("main");
  const switching = current !== v.id;
  // A view that draws itself on its own data (Make, #43) isn't redrawn under the creator's thumb on every refresh.
  if (fromData && !switching && v.selfRendering) { v.refresh?.(main.firstElementChild, r.params); renderTabbar(); return; }
  current = v.id;
  const html = v.render(r.params);
  main.innerHTML = `<section class="view${switching ? "" : " stay"}" id="v-${esc(v.id)}">${html}</section>`;
  if (!switching) main.firstElementChild.style.animation = "none";
  v.mount?.(main.firstElementChild, r.params);
  $(".inline-title").textContent = v.title;
  document.title = `${v.title} · Studio`;
  renderTabbar();
  renderTrail(v);
  if (switching) scrollTo(0, 0);
  onScroll();
}
let raf = 0;
export function rerender() { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { render(true); if (sheetOpen) sheetRefresh?.(); }); }

function renderTabbar() {
  const tabs = getTabOrder().map((id) => views.get(id)).filter(Boolean);
  const bar = $(".tabbar");
  // A page reached from the menu (Ideas, Alerts) belongs to no tab: none is lit, so the bar never points at the wrong one.
  const at = tabs.findIndex((t) => t.id === current || (views.get(current)?.parent === t.id));
  bar.style.setProperty("--tabs", tabs.length);
  bar.style.setProperty("--at", Math.max(0, at));
  bar.innerHTML = `<span class="lens" aria-hidden="true"${at < 0 ? " hidden" : ""}></span>` + tabs.map((t, i) => {
    const n = t.badge?.() || 0;
    return `<button role="tab" aria-selected="${i === at}" data-go="${t.id}" aria-label="${esc(t.title)}${n ? `, ${n} waiting` : ""}">${icon(i === at ? t.icon + "F" : t.icon)}<span>${esc(t.tab)}</span>${n ? `<span class="badge">${n > 99 ? "99+" : n}</span>` : ""}</button>`;
  }).join("");
  $$("[data-go]", bar).forEach((b) => b.onclick = () => { if (b.dataset.go === current) scrollTo({ top: 0, behavior: "smooth" }); else go(b.dataset.go); });
}
function renderTrail(v) {
  const t = $(".topbar .trail"), l = $(".topbar .lead");
  // Every tab carries the menu button; a sub-page keeps its own trail.
  t.innerHTML = (v.trail ? v.trail() : "") + (getTabOrder().includes(v.id) ? `<a class="gbtn icon" href="#/more" aria-label="Menu: ideas, alerts, classic Studio">${icon("list")}</a>` : "");
  l.innerHTML = v.lead ? v.lead() : "";
  v.mountBar?.($(".topbar"));
}

/* ---------- Top bar scroll edge */
function onScroll() { $(".topbar").classList.toggle("scrolled", scrollY > 24); }
addEventListener("scroll", onScroll, { passive: true });

/* ---------- Freshness line and banner (from studio-db.js) */
const LABELS = { "mac-sync": "the Mac's sync", "ideas-run": "the ideas run", "post-queue": "the post queue" };
export function freshLine() {
  const writers = S.fresh?.writers || [];
  const silent = writers.some((w) => w.silent);
  const newest = writers.length ? Math.min(...writers.map((w) => w.age_s)) : null;
  const txt = !S.loaded ? "Loading…" : !writers.length ? "No data has come in yet" : silent ? "Some data is out of date" : `Updated ${ago(newest)}`;
  return `<button class="fresh${silent ? " stale" : ""}" data-fresh><i></i>${esc(txt)}</button>`;
}
export function openFreshness() {
  const writers = S.fresh?.writers || [];
  const every = (s) => s < 5400 ? `${Math.round(s / 60)} min` : s < 129600 ? `${Math.round(s / 3600)} hours` : `${Math.round(s / 86400)} days`;
  openSheet({
    title: "Where the data comes from",
    body: `<div class="group">${writers.map((w) => `<div class="row"><span class="main"><span class="t">${esc((LABELS[w.writer] || w.writer).replace(/^./, (c) => c.toUpperCase()))}</span><span class="s">Expected every ${esc(every(w.max_silence_s))}</span></span><span class="v" style="color:${w.silent ? "var(--red)" : "var(--label-2)"}">${esc(ago(w.age_s))}</span></div>`).join("") || `<div class="row"><span class="main"><span class="t">Nothing yet</span></span></div>`}</div>
      <p class="label" style="margin:0;font-weight:400">Studio checks for changes every 20 seconds while it's open and whenever you come back to it.</p>`,
  });
}
function banner() {
  const b = $(".banner");
  const problems = [];
  if (S.signedOut) problems.push("Your sign-in ended.");
  else if (S.lastOk && Date.now() - S.lastOk > 65000) problems.push(`Can't reach Studio's data. Last loaded ${ago((Date.now() - S.lastOk) / 1000)}.`);
  (S.fresh?.writers || []).filter((w) => w.silent).forEach((w) => problems.push(`${(LABELS[w.writer] || w.writer).replace(/^./, (c) => c.toUpperCase())} hasn't sent anything since ${ago(w.age_s)}. What you see may be out of date.`));
  b.hidden = !problems.length;
  b.innerHTML = icon("warn") + `<span>${problems.map((p) => `<div>${esc(p)}</div>`).join("")}${S.signedOut ? `<div><button class="btn" data-signin style="margin-top:8px;background:var(--label);color:var(--ground)">Sign in again</button></div>` : ""}</span>`;
  // The installed iPhone app has no reload button: a full navigation lets Access run its sign-in inside the app.
  const si = $("[data-signin]", b); if (si) si.onclick = () => location.assign("/" + location.hash);
  document.body.classList.toggle("has-banner", !!problems.length);
  if (problems.length) document.body.style.setProperty("--banner-h", b.offsetHeight + 12 + "px");
}
document.addEventListener("click", (e) => { if (e.target.closest("[data-fresh]")) openFreshness(); });

/* ---------- Bottom sheet: grabber, drag to dismiss, scrim tap, Escape, focus return */
let sheetOpen = null, sheetRefresh = null, lastFocus = null;
export function openSheet({ title, sub = "", body, mount, refresh }) {
  closeSheet(true);
  lastFocus = document.activeElement;
  const scrim = Object.assign(document.createElement("div"), { className: "scrim" });
  const sh = document.createElement("div");
  sh.className = "sheet"; sh.setAttribute("role", "dialog"); sh.setAttribute("aria-modal", "true"); sh.setAttribute("aria-label", title);
  sh.innerHTML = `<div class="grab" aria-hidden="true"><i></i></div><div class="head"><div><h2>${esc(title)}</h2>${sub ? `<div class="sub">${sub}</div>` : ""}</div><button class="close" aria-label="Close">${icon("close")}</button></div><div class="scroll">${body}</div>`;
  document.body.append(scrim, sh);
  document.documentElement.style.overflow = "hidden";
  requestAnimationFrame(() => { scrim.classList.add("on"); sh.classList.add("on"); });
  scrim.onclick = () => closeSheet();
  $(".close", sh).onclick = () => closeSheet();
  $(".close", sh).focus({ preventScroll: true });
  sheetOpen = { scrim, sh };
  sheetRefresh = refresh ? () => refresh(sh) : null;
  mount?.(sh);
  dragToClose(sh);
  return sh;
}
export function closeSheet(instant) {
  if (!sheetOpen) return;
  const { scrim, sh } = sheetOpen;
  sheetOpen = null; sheetRefresh = null;
  document.documentElement.style.overflow = "";
  if (instant) { scrim.remove(); sh.remove(); return; }
  scrim.classList.remove("on"); sh.classList.remove("on"); sh.style.removeProperty("--drag");
  setTimeout(() => { scrim.remove(); sh.remove(); }, 380);
  lastFocus?.focus?.({ preventScroll: true });
}
function dragToClose(sh) {
  let y0 = null, dy = 0, t0 = 0;
  const scroller = $(".scroll", sh);
  sh.addEventListener("pointerdown", (e) => {
    const onScroller = scroller.contains(e.target);
    if (onScroller && scroller.scrollTop > 0) return;
    if (e.target.closest("button, a, input, textarea, select, .slides, [data-nodrag]")) return;
    y0 = e.clientY; dy = 0; t0 = performance.now();
  });
  addEventListener("pointermove", (e) => {
    if (y0 == null || !sheetOpen || sheetOpen.sh !== sh) return;
    dy = Math.max(0, e.clientY - y0);
    if (dy > 4) { sh.classList.add("dragging"); sh.style.setProperty("--drag", dy + "px"); }
  });
  const end = () => {
    if (y0 == null) return;
    const v = dy / Math.max(1, performance.now() - t0);
    y0 = null; sh.classList.remove("dragging");
    if (dy > 120 || v > .6) closeSheet(); else sh.style.setProperty("--drag", "0px");
  };
  addEventListener("pointerup", end); addEventListener("pointercancel", end);
}
addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });

/* ---------- Toast */
let toastT = 0;
export function toast(msg, ms = 2600) {
  const t = $(".toast");
  t.textContent = msg; t.classList.add("on", "glass");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), ms);
}

/** Run a save with a toast; returns true when saved. */
export async function attempt(what, fn) {
  try { await fn(); toast(what); return true; }
  catch (e) { toast(`Not saved: ${e?.message || "Studio didn't answer"}. Try again.`, 5000); return false; }
}

/* Modules written for the classic page (Make, #43) report by setting #status's text: show it as a toast. */
function forwardStatus() {
  const el = document.getElementById("status");
  if (!el) return;
  new MutationObserver(() => { const t = el.textContent.trim(); if (t) { toast(t, /not |couldn|needs|pick/i.test(t) ? 5000 : 2600); el.textContent = ""; } })
    .observe(el, { childList: true, characterData: true, subtree: true });
}

/* ---------- Start */
export async function start() {
  forwardStatus();
  addEventListener("hashchange", () => { closeSheet(true); render(); });
  addEventListener("studio:freshness", (e) => { Object.assign(S, e.detail); banner(); if (current) { const f = $("[data-fresh]"); if (f) f.outerHTML = freshLine(); } });
  try {
    const res = await fetch("/api/config", { credentials: "same-origin", headers: { Accept: "application/json" } });
    if (res.ok) {
      const cfg = await res.json();
      setFeatures(cfg?.features);
    } else {
      setFeatures({ agentsBoard: false });
    }
  } catch {
    setFeatures({ agentsBoard: false });
  }
  render();
  db = await window.claude?.use?.("db");
  if (!db) return;
  READ.forEach((c) => db.collection(c).onSnapshot((snap) => {
    S.col[c] = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
    S.loaded = true;
    rerender();
  }));
}
