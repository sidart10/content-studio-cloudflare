// Performance overview, sized for a phone: totals, the views trend, platforms, followers, top posts and YouTube
// watching for posts first published in the chosen period. Each post is compared with the creator's usual (the median of the
// same platform and format). A YouTube post with a #45 performance page (`perf` collection: retention by beat, holds,
// biggest drop) opens it in a sheet.
import { $, $$, S, list, doc, esc, num, icon, plat, platName, platDot, PLAT, fmtDate, registerView, freshLine, openSheet, safeId, firstImg } from "../app.js";
import { openPiece } from "./piece.js";

let period = (() => { try { return localStorage.getItem("studio.perf.period") || "28"; } catch { return "28"; } })();
let sortBy = "views";
const PERIODS = [["7", "7 days"], ["28", "28 days"], ["all", "All time"]];
const STRIP = ["youtube", "instagram", "tiktok", "x", "linkedin"];
const pct = (v) => v == null ? "–" : `${v.toFixed(v < 10 ? 1 : 0)}%`;
/* A post the daily check hasn't tied to a video yet has the title "Not matched": name it by where and when instead */
const postTitle = (p) => p.label || (p.title && p.title !== "Not matched" ? p.title : "Not matched to a video yet");
const xu = (v) => v == null ? "" : `<span class="xu ${v >= 1.5 ? "hi" : v < 0.67 ? "lo" : ""}">${v.toFixed(1)}× usual</span>`;

function posts() {
  const all = (doc("meta", "analytics")?.posts || []).filter((p) => p.views != null);
  if (period === "all") return all;
  const since = new Date(); since.setDate(since.getDate() - Number(period));
  return all.filter((p) => p.date && new Date(p.date + "T12:00:00") >= since);
}
function sumBy(arr, key) {
  const out = {};
  arr.forEach((p) => { const k = key(p) ?? "–", g = (out[k] = out[k] || { posts: 0, views: 0, list: [] }); g.posts++; g.views += p.views || 0; g.list.push(p.views || 0); });
  Object.values(out).forEach((g) => { const s = g.list.sort((a, b) => a - b), m = s.length >> 1; g.median = s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; });
  return Object.entries(out).sort((a, b) => b[1].views - a[1].views);
}

function trend(series) {
  if (series.length < 2) return `<div class="chart"><p class="caption" style="margin:0">The line appears after a second day of numbers.</p></div>`;
  const W = 340, H = 150, L = 4, R = 4, T = 26, B = 24;
  const mx = Math.max(...series.map((d) => d.views)), mn = Math.min(...series.map((d) => d.views)) * 0.9;
  const X = (i) => L + (i * (W - L - R)) / (series.length - 1), Y = (v) => T + (H - T - B) * (1 - (v - mn) / Math.max(1, mx - mn));
  const pts = series.map((d, i) => `${X(i).toFixed(1)},${Y(d.views).toFixed(1)}`);
  const last = series[series.length - 1], first = series[0];
  const ticks = [0, Math.floor((series.length - 1) / 2), series.length - 1];
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Total views by day, from ${num(first.views)} on ${fmtDate(first.date)} to ${num(last.views)} on ${fmtDate(last.date)}">
    <defs><linearGradient id="fillgrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--signal)" stop-opacity=".32"/><stop offset="1" stop-color="var(--signal)" stop-opacity="0"/></linearGradient></defs>
    <line class="ax" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>
    <path class="ar" d="M${pts[0]} L${pts.join(" L")} L${X(series.length - 1)},${H - B} L${X(0)},${H - B} Z"/>
    <polyline class="ln" points="${pts.join(" ")}"/>
    <circle class="pt" r="5" cx="${X(series.length - 1)}" cy="${Y(last.views)}"/>
    <text class="tx end" x="${X(series.length - 1)}" y="${Y(last.views) - 12}" text-anchor="end">${num(last.views)}</text>
    ${ticks.map((i, n) => `<text class="tx" x="${X(i)}" y="${H - 4}" text-anchor="${n === 0 ? "start" : n === 2 ? "end" : "middle"}">${esc(fmtDate(series[i].date))}</text>`).join("")}
  </svg><p class="caption">Total views across every post measured. Part of each rise is newly measured posts (${series[0].posts} → ${last.posts}).</p></div>`;
}

function render() {
  const a = doc("meta", "analytics");
  const seg = `<div class="seg" role="group" aria-label="Period">${PERIODS.map(([k, l]) => `<button data-per="${k}" aria-pressed="${period === k}">${l}</button>`).join("")}</div>`;
  const head = `<div class="large"><h1>Numbers</h1></div><div style="margin:0 0 var(--s4)">${freshLine()}</div>${seg}`;
  if (!a) return head + (S.loaded ? `<div class="empty">${icon("chart")}<h3>No numbers yet</h3><p>The 9:00 check pulls them every morning.</p></div>` : `<div class="skeleton" style="height:180px"></div>`);
  const ps = posts();
  const views = ps.reduce((s, p) => s + p.views, 0);
  const inter = ps.reduce((s, p) => s + (p.likes || 0) + (p.comments || 0) + (p.shares || 0) + (p.saves || 0), 0);
  const beat = ps.filter((p) => (p.x_usual ?? 0) >= 1).length;
  const stats = [[num(views), "views"], [ps.length, "posts measured"], [views ? pct((100 * inter) / views) : "–", "engagement per view"], [ps.length ? `${beat} of ${ps.length}` : "–", "at or above your usual"]];

  const plats = sumBy(ps, (p) => p.platform), maxV = Math.max(1, ...plats.map(([, g]) => g.views));
  const platRows = plats.map(([k, g]) => `<div class="row" style="display:block"><div style="display:flex;justify-content:space-between;gap:12px;align-items:baseline"><span>${plat(k)}</span><span class="v" style="color:var(--label);font-weight:600">${num(g.views)}</span></div>
    <div class="bar"><i style="width:${Math.max(2, (100 * g.views) / maxV)}%;background:${(PLAT[k] || [])[1] || "var(--label-2)"}"></i></div>
    <div class="s" style="font:var(--t-subhead);color:var(--label-2);margin-top:6px">${g.posts} post${g.posts === 1 ? "" : "s"} · usual ${num(Math.round(g.median))} a post</div></div>`).join("");

  const fol = a.followers || {};
  const folRows = STRIP.filter((k) => (fol[k] || []).length).map((k) => {
    const pts = fol[k], last = pts[pts.length - 1], first = pts[0], ch = pts.length > 1 ? last.count - first.count : null;
    return `<div class="row"><span class="main"><span class="t">${plat(k)}</span><span class="s">${esc(last.account || "")}</span></span><span style="text-align:right;display:grid"><span class="v" style="color:var(--label);font-weight:600">${num(last.count)}</span>${ch ? `<span class="delta" style="${ch < 0 ? "color:var(--red)" : ""}">${ch > 0 ? "+" : ""}${num(ch)}</span>` : ""}</span></div>`;
  }).join("");
  const folTotal = STRIP.reduce((s, k) => s + ((fol[k] || []).slice(-1)[0]?.count || 0), 0);
  const folSince = STRIP.map((k) => (fol[k] || [])[0]?.date).filter(Boolean).sort()[0];

  const key = { views: (p) => p.views, x: (p) => p.x_usual ?? -1 }[sortBy];
  const top = [...ps].sort((x, y) => key(y) - key(x)).slice(0, 10);
  const pieces = list("pieces");
  const topRows = top.map((p, i) => {
    const pc = pieces.find((x) => x.url === p.url);
    const img = pc ? firstImg(pc) : null;
    return `<button class="row tap" data-post="${esc(p.url)}" style="--row-inset:76px"><span class="thumb" style="width:48px;height:48px">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : `<b class="num" style="font:700 17px var(--font-round)">${i + 1}</b>`}</span>
      <span class="main"><span class="t">${esc(postTitle(p))}</span><span class="s" style="display:flex;gap:8px;align-items:center">${plat(p.platform)}<span>${esc(fmtDate(p.date))}</span></span></span>
      <span style="display:grid;justify-items:end;gap:2px"><span class="v" style="color:var(--label);font-weight:600">${num(p.views)}</span>${xu(p.x_usual)}</span></button>`;
  }).join("");

  const yt = ps.filter((p) => p.platform === "youtube" && (p.avd_s != null || p.avg_view_pct != null)).sort((x, y) => y.views - x.views).slice(0, 8);
  const ytRows = yt.map((p) => `<button class="row tap" data-post="${esc(p.url)}"><span class="main"><span class="t">${esc(postTitle(p))}</span><span class="s">${p.avd_s != null ? `${Math.floor(p.avd_s / 60)}:${String(p.avd_s % 60).padStart(2, "0")} watched on average` : ""}${p.watch_min != null ? ` · ${num(p.watch_min)} min in all` : ""}</span></span>
    <span class="v" style="color:var(--label);font-weight:600">${p.avg_view_pct_bad ? "check" : pct(p.avg_view_pct)}</span></button>`).join("");

  return `${head}
    <section class="section"><div class="stats">${stats.map(([b, s]) => `<div class="stat"><b>${esc(b)}</b><span>${esc(s)}</span></div>`).join("")}</div>
      <p class="note">For posts first published ${period === "all" ? "at any time" : `in the last ${period} days`}.${a.personal_left_out ? ` ${a.personal_left_out} personal posts left out.` : ""}</p></section>
    <section class="section"><h2>Views over time</h2>${trend(a.series || [])}</section>
    <section class="section"><h2>Platforms</h2><div class="group">${platRows || `<div class="row"><span class="main"><span class="t">No posts in this period</span></span></div>`}</div></section>
    <section class="section"><h2>Top posts</h2><div class="seg" role="group" aria-label="Sort" style="margin-bottom:var(--s3)">${[["views", "Most views"], ["x", "Best vs usual"]].map(([k, l]) => `<button data-sort="${k}" aria-pressed="${sortBy === k}">${l}</button>`).join("")}</div>
      <div class="group">${topRows || `<div class="row"><span class="main"><span class="t">No posts in this period</span></span></div>`}</div></section>
    ${testsSection()}${usageSection()}${costSection()}
    ${ytRows ? `<section class="section"><h2>YouTube watching<small>average viewed</small></h2><div class="group">${ytRows}</div></section>` : ""}
    ${folRows ? `<section class="section"><h2>Followers<small class="num">${num(folTotal)}</small></h2><div class="group">${folRows}</div><p class="note">Change since ${esc(fmtDate(folSince))}, read every morning.</p></section>` : ""}`;
}

/* A post: its numbers, and for YouTube the #45 page (retention with beats, holds, biggest drop) when it exists */
function openPost(url) {
  const p = (doc("meta", "analytics")?.posts || []).find((x) => x.url === url);
  if (!p) return;
  const ytId = (url.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{11})/) || [])[1];
  const page = ytId ? doc("perf", "youtube-" + ytId) || doc("perf", ytId) : null;
  const pc = list("pieces").find((x) => x.url === url);
  const cost = pc && (doc("meta", "costs")?.videos || []).find((v) => v.video === pc.project);
  const facts = [cost && ["Cost of this video", `${money(cost.cost_usd)}${cost.per_post_usd != null ? ` · ${money(cost.per_post_usd)} a post` : ""}`], ["Views", num(p.views)], ["Against your usual", p.x_usual != null ? `${p.x_usual.toFixed(1)}×` : "–"], ["Likes", num(p.likes)], ["Comments", num(p.comments)], ["Shares", num(p.shares)],
    p.saves != null && ["Saves", num(p.saves)], p.reach != null && ["Reach", num(p.reach)], p.avd_s != null && ["Average watched", `${Math.floor(p.avd_s / 60)}:${String(p.avd_s % 60).padStart(2, "0")}`], p.avg_view_pct != null && !p.avg_view_pct_bad && ["Average viewed", pct(p.avg_view_pct)]].filter(Boolean);
  openSheet({
    title: postTitle(p), sub: `${esc(platName(p.platform))} · ${esc(fmtDate(p.date, { month: "short", day: "numeric", year: "numeric" }))}`,
    body: `${page ? retention(page) : ""}<div class="group">${facts.map(([k, v]) => `<div class="row"><span class="main"><span class="t">${esc(k)}</span></span><span class="v" style="color:var(--label);font-weight:600">${esc(v)}</span></div>`).join("")}</div>
      ${pc ? `<button class="btn wide" data-piece>See the post</button>` : ""}<a class="btn plain" href="${esc(url)}" target="_blank" rel="noopener" style="justify-self:start;padding:0">Open on ${esc(platName(p.platform))}</a>`,
    mount: (sh) => { const b = $("[data-piece]", sh); if (b) b.onclick = () => openPiece(pc.id); },
  });
}
function retention(pg) {
  const r = pg.retention || [];
  if (r.length < 2) return "";
  const W = 340, H = 140, T = 8, B = 22, mx = Math.max(1, ...r.map((x) => x[1]));
  const X = (f) => f * W, Y = (v) => T + (H - T - B) * (1 - v / mx);
  const dur = pg.duration_s || 1;
  const pts = r.map((x) => `${X(x[0]).toFixed(1)},${Y(x[1]).toFixed(1)}`).join(" ");
  const drop = pg.biggest_drop;
  const holds = [pg.hold_3s != null && ["Still watching at 3 s", pct(100 * pg.hold_3s)], pg.hold_30s != null && ["At 30 s", pct(100 * pg.hold_30s)]].filter(Boolean);
  return `<div class="stack"><span class="label">Where people left</span><div class="chart ret"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Audience retention over the video">
    ${drop ? `<rect class="drop" x="${X(drop.from_s / dur)}" y="${T}" width="${Math.max(3, X((drop.to_s - drop.from_s) / dur))}" height="${H - T - B}"/>` : ""}
    ${(pg.beats || []).map((b) => `<line class="beat" x1="${X(b.start_s / dur)}" x2="${X(b.start_s / dur)}" y1="${T}" y2="${H - B}"/>`).join("")}
    <line class="ax" x1="0" x2="${W}" y1="${H - B}" y2="${H - B}"/><polyline class="ln" points="${pts}"/>
    <text class="tx" x="0" y="${H - 4}">0:00</text><text class="tx" x="${W}" y="${H - 4}" text-anchor="end">${Math.floor(dur / 60)}:${String(Math.round(dur % 60)).padStart(2, "0")}</text></svg>
    ${drop?.beat_text ? `<p class="caption">Biggest drop: “${esc(drop.beat_text)}”</p>` : ""}</div>
    ${holds.length ? `<div class="group">${holds.map(([k, v]) => `<div class="row"><span class="main"><span class="t">${esc(k)}</span></span><span class="v" style="color:var(--label);font-weight:600">${esc(v)}</span></div>`).join("")}</div>` : ""}</div>`;
}

/* What it cost (#36 story 30): the spend ledger by video, per post. Dollars only where the provider bills dollars;
   HeyGen credits and ElevenLabs characters are shown as units. */
const money = (v) => v == null ? "–" : v >= 100 ? `$${Math.round(v)}` : v >= 1 ? `$${v.toFixed(2)}` : v > 0 ? `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}¢` : "$0";
const UNIT = { credits: "credits", characters: "characters", usd: "" };
const unitsLine = (us) => (us || []).filter((u) => u.unit !== "usd" && u.units).map((u) => `${num(u.units)} ${u.provider_words || u.provider} ${UNIT[u.unit] ?? u.unit}`).join(" · ");
function costSection() {
  const c = doc("meta", "costs");
  if (!c || !(c.videos || []).length) return "";
  const rows = c.videos.slice(0, 8).map((v, i) => `<button class="row tap" data-cost="${i}"><span class="main"><span class="t">${esc(v.title || v.video)}</span><span class="s">${esc([v.posts ? `${v.posts} post${v.posts === 1 ? "" : "s"}` : "not posted yet", unitsLine(v.units)].filter(Boolean).join(" · "))}</span></span>
    <span style="display:grid;justify-items:end;gap:2px"><span class="v" style="color:var(--label);font-weight:600">${money(v.cost_usd)}</span>${v.per_post_usd != null ? `<span class="xu">${money(v.per_post_usd)} a post</span>` : ""}</span></button>`).join("");
  return `<section class="section"><h2>What it cost<small class="num">${money(c.month_usd)} this month</small></h2><div class="group">${rows}</div>
    <p class="note">Paid calls recorded since ${esc(fmtDate((c.since || "").slice(0, 10)))}.${c.unattributed_usd ? ` ${money(c.unattributed_usd)} more isn't tied to a video (research and data pulls).` : ""}</p></section>`;
}
function openCost(i) {
  const c = doc("meta", "costs"), v = c?.videos?.[i];
  if (!v) return;
  openSheet({
    title: v.title || v.video, sub: v.posts ? `${v.posts} post${v.posts === 1 ? "" : "s"} · ${money(v.per_post_usd)} a post` : "Not posted yet",
    body: `<div class="group">${(v.units || []).map((u) => `<div class="row"><span class="main"><span class="t">${esc(u.provider_words || u.provider)}</span><span class="s">${esc(`${u.calls} call${u.calls === 1 ? "" : "s"}`)}</span></span><span class="v" style="color:var(--label);font-weight:600">${u.unit === "usd" ? money(u.cost_usd) : `${num(u.units)} ${UNIT[u.unit] ?? u.unit}`}</span></div>`).join("")}
      <div class="row"><span class="main"><span class="t">In dollars</span></span><span class="v" style="color:var(--label);font-weight:600">${money(v.cost_usd)}</span></div></div>
      <p class="label" style="margin:0;font-weight:400">${esc(c.note || "")}</p>`,
  });
}

/* Cost and time per video (meta/usage, from tools.analytics.video_costs): model tokens at API list price, paid calls,
   agent hours, the creator's hours and days to the first post. Token dollars measure use; the creator pays subscriptions. */
const big = (v) => v == null ? "–" : v >= 100 ? `$${Math.round(v).toLocaleString("en-US")}` : money(v);
const tok = (n) => n == null ? "–" : n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(0)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : `${n}`;
const hrs = (h) => h == null ? "–" : `${h >= 10 ? Math.round(h) : h.toFixed(1)} h`;
const MODEL = { "claude-fable-5-2": "Fable 5.2", "claude-opus-5-5": "Opus 5.5", "claude-sonnet-5-5": "Sonnet 5.5", "claude-haiku-5-5": "Haiku 5.5" };
const monthName = (m) => new Date(`${m}-15T12:00:00`).toLocaleDateString("en-US", { month: "long" });
let usageAll = false;
const one = (x) => x == null ? "–" : String(Math.round(x * 10) / 10);
function usageSection() {
  const u = doc("meta", "usage");
  if (!u || !(u.videos || []).length) return "";
  const f = u.finished || {}, a = u.all || {};
  const stats = [[big(f.median_total_usd), "a finished video"], [hrs(f.median_agent_hours), "agent working"], [hrs(f.median_sid_hours), "from you"], [f.median_calendar_days != null ? `${Math.round(f.median_calendar_days)} days` : "–", "start to first post"]];
  const months = (u.months || []).filter((m) => m.usd >= 1).slice(-3).map((m) => `<div class="row"><span class="main"><span class="t">${esc(monthName(m.month))}</span><span class="s">${esc(`${tok(m.tokens)} tokens · ${hrs(m.agent_hours)} agent working`)}</span></span><span class="v" style="color:var(--label);font-weight:600">${big(m.usd)}</span></div>`).join("");
  const shown = usageAll ? u.videos : u.videos.slice(0, 8);
  const rows = shown.map((v, i) => `<button class="row tap" data-usage="${i}"><span class="main"><span class="t">${esc(v.title || v.video)}</span><span class="s" style="white-space:normal">${esc([`${hrs(v.agent_hours)} agent`, `${hrs(v.sid_hours)} you`, v.calendar_days != null ? `${v.calendar_days} days` : (v.first_post ? "" : "not posted yet"), v.score?.notes?.rounds ? `${v.score.notes.notes} note${v.score.notes.notes === 1 ? "" : "s"}` : "", v.partial ? "early work missing" : ""].filter(Boolean).join(" · "))}</span></span>
    <span style="display:grid;justify-items:end;gap:2px"><span class="v" style="color:var(--label);font-weight:600">${big(v.total_usd)}</span><span class="xu">${tok(v.tokens_total)} tokens</span></span></button>`).join("");
  const unpriced = Object.keys(u.unpriced_models || {});
  const tr = u.scorecard?.trend, lim = u.limits?.codex;
  const half = (h, name) => `<div class="row"><span class="main"><span class="t">${esc(`${name} · ${h.videos} videos`)}</span><span class="s" style="white-space:normal">${esc([`${one(h.rounds)} rounds a video`, h.x_usual != null ? `${h.x_usual}x your usual views` : "", h.critic_picks ? `critic agreed on ${Math.round(h.critic_agreement * h.critic_picks)} of ${h.critic_picks} picks` : ""].filter(Boolean).join(" · "))}</span></span>
    <span style="display:grid;justify-items:end;gap:2px"><span class="v" style="color:var(--label);font-weight:600">${esc(one(h.notes_per_round))}</span><span class="xu">notes a round</span></span></div>`;
  const trend = tr ? `<h3 class="label" style="margin:var(--s3) 0 var(--s1)">Are they getting better?</h3><div class="group">${half(tr.earlier, "Earlier half")}${half(tr.later, "Later half")}</div>
    <p class="note">Notes a round is how many notes you left each time you reviewed a cut; fewer means it needed less fixing. Views are against your usual for the same platform and kind of post. The halves split your posted videos by date, at ${esc(fmtDate(tr.later.from))}.</p>` : "";
  const limit = lim ? `<div class="group" style="margin-top:var(--s3)"><div class="row"><span class="main"><span class="t">Codex plan</span><span class="s" style="white-space:normal">${esc([lim.resets_at ? `resets ${fmtDate(lim.resets_at.slice(0, 10))}` : "", lim.credits_balance != null ? `${num(Math.round(lim.credits_balance))} credits left` : "", lim.as_of ? `read ${fmtDate(lim.as_of.slice(0, 10))}` : ""].filter(Boolean).join(" · "))}</span></span><span class="v" style="color:var(--label);font-weight:600">${esc(`${Math.round(lim.used_percent)}% of the week used`)}</span></div></div>
    <p class="note">Claude Code and Antigravity keep their allowance in their own apps and write no number we can read, so only Codex shows here.</p>` : "";
  return `<section class="section"><h2>Cost and time per video<small class="num">${big(a.total_usd)} in all</small></h2>
    <div class="stats">${stats.map(([b, s]) => `<div class="stat"><b>${esc(b)}</b><span>${esc(s)}</span></div>`).join("")}</div>
    <p class="note">The middle of ${f.fully_covered ?? 0} posted videos whose whole history was recorded. Dollars are what the same tokens cost at API list price, not a bill.</p>
    ${months ? `<div class="group">${months}</div>` : ""}
    ${trend}
    <div class="group" style="margin-top:var(--s3)">${rows}</div>
    ${u.videos.length > 8 ? `<button class="btn plain" data-usage-all style="justify-self:start;padding:var(--s2) 0">${usageAll ? "Show fewer" : `Show all ${u.videos.length}`}</button>` : ""}
    <p class="note">Recorded from ${esc(fmtDate(u.covered_from))} to ${esc(fmtDate(u.through))}. ${big(a.workspace_usd)} more went on work tied to no video (tools, tickets, posts).${unpriced.length ? ` ${esc(unpriced.join(", "))} is counted in tokens but has no price yet.` : ""}</p>${limit}</section>`;
}
function openUsage(i) {
  const u = doc("meta", "usage"), v = u?.videos?.[i];
  if (!v) return;
  const row = (k, val, s = "") => `<div class="row"><span class="main"><span class="t">${esc(k)}</span>${s ? `<span class="s">${esc(s)}</span>` : ""}</span><span class="v" style="color:var(--label);font-weight:600">${esc(val)}</span></div>`;
  const models = Object.entries(v.by_model_usd || {}).map(([m, usd]) => row(MODEL[m] || m, usd ? big(usd) : "no price yet")).join("");
  const units = Object.entries(v.paid_units || {}).filter(([, x]) => x.units).map(([p, x]) => row(p === "voice" ? "Voice" : p === "twin" ? "Twin" : p, `${num(x.units)} ${UNIT[x.unit] ?? x.unit}`, "inside your plan")).join("");
  const s = v.score || {}, n = s.notes, c = s.critic, w = s.views, ap = s.approved;
  const score = [
    n ? row("Your notes", n.rounds ? `${n.notes} in ${n.rounds} round${n.rounds === 1 ? "" : "s"}` : "none", n.rounds ? `${one(n.notes_per_round)} a round${n.open ? ` · ${n.open} still open` : ""}` : "") : "",
    ap ? row("Approved", ap.version ? `version ${ap.version}` : "yes", fmtDate(ap.date)) : "",
    c && c.picks ? row("Critic agreed with your pick", `${c.agreed} of ${c.picks}`, c.handed_to_critic ? `${c.handed_to_critic} more you left to the critic` : "") : (c && c.handed_to_critic ? row("Styleframe picks", "left to the critic", `${c.handed_to_critic} pick${c.handed_to_critic === 1 ? "" : "s"}`) : ""),
    w && w.x_usual != null ? row("Views against your usual", `${w.x_usual}x`, `${num(w.views)} views over ${w.posts} post${w.posts === 1 ? "" : "s"}`) : "",
  ].join("");
  openSheet({
    title: v.title || v.video, sub: v.first_post ? `First posted ${fmtDate(v.first_post)}${v.calendar_days != null ? ` · ${v.calendar_days} days after it started` : ""}` : "Not posted yet",
    body: `<div class="group">${row("Total", big(v.total_usd))}${row("Model tokens", big(v.token_usd), `${tok(v.tokens_total)} tokens at list price`)}${models}${row("Paid calls", money(v.paid_usd), "data, images, video")}${units}</div>
      <div class="group">${row("Agent working", hrs(v.agent_hours), `${v.sessions} session${v.sessions === 1 ? "" : "s"} over ${v.days_worked} day${v.days_worked === 1 ? "" : "s"}`)}${row("From you", hrs(v.sid_hours), `${v.sid_messages} message${v.sid_messages === 1 ? "" : "s"} typed`)}</div>
      ${score ? `<div class="group">${score}</div>` : ""}
      ${v.partial ? `<p class="cap open">This video started before ${esc(fmtDate(u.covered_from))}, so its earlier work isn't counted.</p>` : ""}
      <p class="label" style="margin:0;font-weight:400">${esc(u.note || "")}</p>`,
  });
}

/* Tests (#46, story 28): each trial reel or hook test with its variants, the winner and the lesson. */
const pc = (v) => v == null ? "–" : `${(100 * v).toFixed(v < 0.1 ? 1 : 0)}%`;
function testsSection() {
  const t = doc("meta", "tests")?.tests || [];
  if (!t.length) return "";
  const rows = t.slice(0, 8).map((x, i) => `<button class="row tap" data-test="${i}"><span class="main"><span class="t">${esc(x.title || x.vid)}</span><span class="s">${esc(x.state_words || "")}</span></span>${x.winner ? `<span class="pill good">${esc(x.winner)} won</span>` : `<span class="pill">${esc(x.decided ? "Too close" : "Running")}</span>`}</button>`).join("");
  return `<section class="section"><h2>Tests<small class="num">${t.length}</small></h2><div class="group">${rows}</div><p class="note">Every Short goes to Instagram first as a trial reel, read at 48 hours.</p></section>`;
}
function openTest(i) {
  const x = (doc("meta", "tests")?.tests || [])[i];
  if (!x) return;
  const m = (v) => { const z = v.measures || {}; return [["Views", num(z.views ?? v.views)], ["Left in 3 s", z.skip_rate != null ? `${z.skip_rate.toFixed(0)}%` : "–"], ["Watched", pc(z.watch_share)], ["Shares + saves per reach", z.ss_per_reach != null ? `${(100 * z.ss_per_reach).toFixed(2)}%` : "–"]]; };
  openSheet({
    title: x.title || x.vid, sub: esc(x.state_words || ""),
    body: `${x.lesson ? `<p class="cap open">${esc(x.lesson)}</p>` : ""}<div class="vs">${(x.variants || []).map((v) => `<div class="var${v.label === x.winner ? " win" : ""}"><h4><span>Hook ${esc(v.label)}</span>${v.label === x.winner ? `<span class="pill good">Winner</span>` : ""}</h4>${v.hook ? `<q>${esc(v.hook)}</q>` : ""}
      <dl class="facts">${m(v).map(([k, val]) => `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>`).join("")}</dl>${/^https?:/.test(v.url || "") ? `<a class="btn plain" href="${esc(v.url)}" target="_blank" rel="noopener" style="justify-self:start;padding:0">Open the reel</a>` : ""}</div>`).join("")}</div>
      ${x.vs_usual ? `<p class="label" style="margin:0;font-weight:400">${esc(x.vs_usual)}</p>` : ""}`,
  });
}

function mount(root) {
  $$("[data-cost]", root).forEach((b) => b.onclick = () => openCost(+b.dataset.cost));
  $$("[data-usage]", root).forEach((b) => b.onclick = () => openUsage(+b.dataset.usage));
  $$("[data-usage-all]", root).forEach((b) => b.onclick = () => { usageAll = !usageAll; rerenderSelf(root); });
  $$("[data-test]", root).forEach((b) => b.onclick = () => openTest(+b.dataset.test));
  $$("[data-per]", root).forEach((b) => b.onclick = () => { period = b.dataset.per; try { localStorage.setItem("studio.perf.period", period); } catch {} rerenderSelf(root); });
  $$("[data-sort]", root).forEach((b) => b.onclick = () => { sortBy = b.dataset.sort; rerenderSelf(root); });
  $$("[data-post]", root).forEach((b) => b.onclick = () => openPost(b.dataset.post));
}
function rerenderSelf(root) { root.innerHTML = render(); mount(root); }

registerView({ id: "performance", title: "Numbers", tab: "Numbers", icon: "chart", render, mount });
