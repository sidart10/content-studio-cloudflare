// Calendar: a week strip and the chosen day's list. Swipe the strip (or use the arrows) for the week before or after;
// tap a post for its preview in a bottom sheet, where Post now / Schedule are the creator's send-it.
import { $, $$, S, list, esc, icon, iso, fmtDate, fmtTime, plat, platName, platDot, firstImg, PLAT, registerView, go, route, freshLine, openSheet } from "../app.js";
import { openGroup, groupPieces, markOf, queuedOf, statusPill, isVertical } from "./piece.js";
import { approvalsBar, wireApprovals } from "./approvals.js";

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const monday = (d) => { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const stateOf = (p) => markOf(p)?.kind === "posted" ? "posted" : queuedOf(p) ? "scheduled" : p.check ? "checking" : p.status;

function selected() {
  const d = route().params.get("d");
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + "T12:00:00") : new Date();
}
const dated = () => {
  const by = {};
  list("pieces").forEach((p) => { if (p.date) (by[p.date] = by[p.date] || []).push(p); });
  return by;
};

function render() {
  const sel = selected(), selK = iso(sel), today = iso(new Date());
  const by = dated();
  const start = monday(sel);
  const days = [...Array(7)].map((_, i) => addDays(start, i));
  const end = days[6];
  const range = start.getMonth() === end.getMonth()
    ? start.toLocaleDateString(undefined, { month: "long", year: "numeric" })
    : `${start.toLocaleDateString(undefined, { month: "short" })} – ${end.toLocaleDateString(undefined, { month: "short", year: "numeric" })}`;
  const strip = days.map((d, i) => {
    const k = iso(d), ps = by[k] || [];
    const plats = [...new Set(ps.map((p) => p.platform))].slice(0, 4);
    const label = `${d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}, ${ps.length ? groupPieces(ps).length + " posts" : "nothing planned"}`;
    return `<button data-day="${k}" aria-pressed="${k === selK}" class="${k === today ? "today" : ""}" aria-label="${esc(label)}"><span class="dow">${DOW[i]}</span><span class="dn">${d.getDate()}</span><span class="dots">${plats.map((p) => `<i style="background:${(PLAT[p] || [])[1] || "var(--label-3)"}"></i>`).join("")}</span></button>`;
  }).join("");

  const groups = groupPieces((by[selK] || []).slice().sort((a, b) => String(a.time || "99").localeCompare(String(b.time || "99"))));
  const slots = new Map();
  groups.forEach((g) => { const t = g.map((x) => x.time).filter(Boolean).sort()[0] || ""; (slots.get(t) || slots.set(t, []).get(t)).push(g); });
  const dayList = groups.length ? [...slots].map(([t, gs]) => `<div class="slot"><span class="when">${t ? esc(fmtTime(t).replace(" ", " ")) : "Any time"}</span><div class="group">${gs.map(rowHtml).join("")}</div></div>`).join("")
    : !S.loaded ? `<div class="skeleton"></div>`
    : `<div class="empty" style="padding:var(--s8) var(--s4)">${icon("calendar")}<h3>Nothing on ${esc(sel.toLocaleDateString(undefined, { weekday: "long" }))}</h3><p>Ready posts without a date wait below; schedule one from its preview.</p></div>`;

  const undated = groupPieces(list("pieces").filter((p) => !p.date && ["ready", "approved"].includes(p.status) && !markOf(p)));
  const next = list("pieces").filter((p) => p.date && p.date > selK && stateOf(p) !== "posted").sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")))[0];

  return `<div class="large"><h1>Schedule</h1></div><div style="margin:0 0 var(--s4)">${freshLine()}</div>
    <div class="weekhead"><h2>${esc(range)}</h2><div class="nav"><button class="navbtn" data-week="-1" aria-label="Week before">${icon("chevL")}</button><button class="navbtn" data-week="1" aria-label="Week after">${icon("chevR")}</button></div></div>
    <div class="week" role="group" aria-label="Week">${strip}</div>
    ${approvalsBar(iso(start))}
    <section class="section"><h2>${esc(selK === today ? "Today" : sel.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }))}<small class="num">${groups.length ? groups.length + (groups.length === 1 ? " post" : " posts") : ""}</small></h2>${dayList}
      ${next ? `<button class="btn plain" data-jump="${esc(next.date)}" style="margin-top:var(--s2);padding:0">Next: ${esc(fmtDate(next.date, { weekday: "short", month: "short", day: "numeric" }))}</button>` : ""}</section>
    ${undated.length ? `<section class="section"><h2>Ready, no date<small class="num">${undated.length}</small></h2><div class="group" style="--row-inset:80px">${undated.map(rowHtml).join("")}</div></section>` : ""}`;
}

function rowHtml(g) {
  const p = g[0], st = stateOf(p), img = firstImg(p);
  const where = g.length > 1 ? `<span class="hstack" style="gap:4px">${g.map((x) => platDot(x.platform)).join("")}<span>${g.length} platforms</span></span>` : plat(p.platform);
  return `<button class="row tap" data-group="${esc(g.map((x) => x.id).join(","))}" style="--row-inset:80px"><span class="thumb${isVertical(p) ? " v" : ""}">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : icon(isVertical(p) ? "play" : "list")}</span>
    <span class="main"><span class="t">${esc(p.label || p.title)}</span><span class="s" style="display:flex;gap:8px;align-items:center">${where}</span><span style="margin-top:4px">${statusPill(st)}</span></span>${icon("chevR", "chev")}</button>`;
}

function mount(root) {
  const sel = selected();
  wireApprovals(root);
  let swiped = false;
  $$("[data-day]", root).forEach((b) => b.onclick = () => { if (swiped) { swiped = false; return; } go("calendar", { d: b.dataset.day }); });
  $$("[data-week]", root).forEach((b) => b.onclick = () => go("calendar", { d: iso(addDays(sel, 7 * +b.dataset.week)) }));
  $$("[data-jump]", root).forEach((b) => b.onclick = () => go("calendar", { d: b.dataset.jump }));
  const pieces = list("pieces");
  $$("[data-group]", root).forEach((b) => b.onclick = () => openGroup(b.dataset.group.split(",").map((id) => pieces.find((p) => p.id === id)).filter(Boolean)));
  // swipe the week strip
  const strip = $(".week", root);
  let x0 = null, y0 = null;
  strip.addEventListener("pointerdown", (e) => { x0 = e.clientX; y0 = e.clientY; });
  strip.addEventListener("pointerup", (e) => {
    if (x0 == null) return;
    const dx = e.clientX - x0, dy = e.clientY - y0; x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) swiped = true, go("calendar", { d: iso(addDays(sel, dx < 0 ? 7 : -7)) });
  });
}

registerView({
  id: "calendar", title: "Schedule", tab: "Schedule", icon: "calendar", render, mount,
  trail: () => `<button class="gbtn" data-today>Today</button>`,
  mountBar: (bar) => { const b = $("[data-today]", bar); if (b) b.onclick = () => go("calendar"); },
});
