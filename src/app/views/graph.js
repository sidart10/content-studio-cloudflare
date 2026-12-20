// Graph (content-agent#137, step 4): how everything we make connects, with the creator's goals at the top. Its own page,
// reached from the menu (the creator, 2026-12-19: "own entry"), look-only in this first version.
//   - Goals: one row per platform goal (10,000 followers each), its progress and which topic groups its views came from.
//   - Find: type a few words, get projects, topics, ideas, people, posts; tap one to see what it connects to.
//   - The hierarchy: topic group > topic > project, each with projects, posts and views added up.
//   - Strays and not reused: the builder's lists, each a sheet of the things on it.
// A thing opened shows where it sits (its parents), what it connects to in plain words and a small map of its
// neighbours drawn with Cytoscape.js (MIT, public/vendor, loaded only when the map is asked for).
// Data: the `graph` collection, written by the Mac's sync from content-agent tools/workspace/graph.py `studio_writes`:
// graph/summary (goals, lists, counts) plus graph/nodes-N rows [id, kind, title, parent, level, extra] and
// graph/edges-N rows [from, relation, to]. Memory notes come with their title, summary and links only.
import { $, $$, esc, num, icon, doc, docs, list, registerView, registerMoreRow, openSheet, closeSheet, freshLine, platDot, platName, fmtDate } from "../app.js";

const KIND = { goal: "Goal", group: "Topic group", topic: "Topic", project: "Video or project", idea: "Idea", asset: "Asset", post: "Post",
  series: "Series", person: "Person", company: "Company", experiment: "Experiment", memory: "Memory note", taste: "Taste file", skill: "Skill" };
const FIND_KINDS = ["project", "topic", "series", "person", "company", "idea", "post", "group", "goal", "experiment", "memory", "skill", "taste", "asset"];
// What a connection means, read from the thing that is open: [outgoing, incoming].
const REL = {
  about: ["About", "What is about it"], became: ["Its posts", "Came from"], came_from: ["Came from the idea", "Became the project"],
  changed: ["Changed", "Changed by"], counts_toward: ["Counts toward", "Posts that count toward it"], hands_off_to: ["Hands off to", "Handed off from"],
  links_to: ["Links to", "Linked from"], made: ["Made", "Made by"], part_of: ["Part of", "Its parts"], reads: ["Reads", "Read by"],
  reused: ["Reused", "Reused by"], tested_in: ["Tested in", "Tests"],
};
const LIST_LABEL = {
  undecided_ideas: "Ideas with no decision", stalled_projects: "Projects that stopped moving", unused_assets: "Assets in no finished video",
  unrecorded_media: "Media not in any bank", unmatched_posts: "Posts matched to no project", loose_memory_notes: "Memory notes with no links",
  unfolded_rules: "Corrections not folded into a rule", templates: "Graphics templates used once or never", cleared_broll: "B-roll cleared for reuse, never reused",
  not_repurposed: "Published videos never repurposed",
};
const SHOWN = 40;

/* ---------- The graph, put back together from its documents (rebuilt only when the summary changes) */
let G = null;
function graph() {
  const sum = doc("graph", "summary");
  if (!sum) return null;
  const key = `${sum.as_of}|${JSON.stringify(sum.parts)}`;
  if (G?.key === key) return G;
  const all = docs("graph"), rows = (p) => Array.from({ length: (sum.parts || {})[p] || 0 }, (_, i) => all[`${p}-${i}`]?.rows || []).flat();
  const nodes = new Map(), kids = new Map(), out = new Map(), inn = new Map();
  for (const [id, kind, title, parent, level, x] of rows("nodes")) {
    nodes.set(id, { id, kind, title, parent, level, ...(x || {}) });
    if (parent) (kids.get(parent) || kids.set(parent, []).get(parent)).push(id);
  }
  for (const [a, rel, b] of rows("edges")) {
    (out.get(a) || out.set(a, []).get(a)).push([rel, b]);
    (inn.get(b) || inn.set(b, []).get(b)).push([rel, a]);
  }
  const complete = Object.entries(sum.parts || {}).every(([p, n]) => Array.from({ length: n }, (_, i) => all[`${p}-${i}`]).every(Boolean));
  G = { key, sum, nodes, kids, out, inn, complete };
  return G;
}
const node = (id) => G?.nodes.get(id);
const roll = (n) => n?.r ? { projects: n.r[0], posts: n.r[1], views: n.r[2] } : null;
const many = (n, one, more = one + "s") => `${num(n)} ${n === 1 ? one : more}`;
const rollText = (r, { noViews = false, noProjects = false } = {}) => r ? [noProjects ? "" : many(r.projects, "project"), many(r.posts, "post"), noViews ? "" : `${num(r.views)} views`].filter(Boolean).join(" · ") : "";
const chain = (n) => { const up = []; let p = n && node(n.parent); while (p && up.length < 6) { up.unshift(p); p = node(p.parent); } return up; };
const madeVideo = (n) => n?.kind === "project" && list("make").some((m) => m.id === n.id.replace(/^project:/, "")) ? n.id.replace(/^project:/, "") : null;
/** The one line under a thing's name: what it is, where it sits and what it adds up to. */
function line(n) {
  const where = chain(n).filter((p) => p.kind !== "goal").map((p) => p.title).slice(-2).join(" › ");
  const bits = [KIND[n.kind] || n.kind];
  if (n.kind === "post") bits.push(`${platName(n.platform)}${n.views != null ? ` · ${num(n.views)} views` : ""}`);
  else if (n.kind === "project" && n.phase) bits.push(String(n.phase).replace(/_/g, " "));
  else if (n.kind === "idea" && n.status) bits.push(n.status);
  if (where) bits.push(where);
  return bits.join(" · ");
}

/* ---------- Find: every word must match; titles count most, projects and topics first */
const words = (s) => String(s || "").toLowerCase().match(/[a-z0-9]+/g)?.filter((w) => w.length > 1) || [];
function find(q, limit = 25) {
  const want = words(q);
  if (!want.length || !G) return [];
  const hits = [];
  for (const n of G.nodes.values()) {
    const title = words(`${n.title} ${n.id.split(":")[1]} ${(n.aliases || []).join(" ")}`).join(" "), rest = words(`${n.d || ""} ${n.group || ""}`).join(" ");
    let score = 0, all = true;
    for (const w of want) {
      const re = new RegExp(`\\b${w}`);
      if (re.test(title)) score += 3; else if (re.test(rest)) score += 1; else { all = false; break; }
    }
    if (all) hits.push([score - FIND_KINDS.indexOf(n.kind) * 0.1 + (["project", "topic", "series"].includes(n.kind) ? 2 : 0), n]);
  }
  return hits.sort((a, b) => b[0] - a[0]).slice(0, limit).map((h) => h[1]);
}

/* ---------- One thing opened: where it sits, what it connects to, a map of its neighbours */
function connections(n) {
  const groups = new Map();
  const add = (label, id) => { const m = node(id); if (m) (groups.get(label) || groups.set(label, []).get(label)).push(m); };
  for (const [rel, b] of G.out.get(n.id) || []) add((REL[rel] || [rel])[0], b);
  for (const [rel, a] of G.inn.get(n.id) || []) add((REL[rel] || [rel, rel])[1], a);
  // A topic, group or goal also lists what sits under it, if no connection already named it.
  const listed = new Set([...groups.values()].flat().map((m) => m.id));
  const under = (G.kids.get(n.id) || []).map(node).filter((m) => m && !listed.has(m.id));
  if (under.length) groups.set("Under it", under);
  const order = (m) => ["project", "topic", "group", "series", "person", "company", "idea", "post", "asset"].indexOf(m.kind);
  return [...groups.entries()].map(([label, items]) => [label, items.sort((a, b) => (order(a) - order(b)) || (b.views || 0) - (a.views || 0) || a.title.localeCompare(b.title))]);
}
function itemRow(m) {
  return `<button class="row tap gr-item" data-node="${esc(m.id)}"><span class="main"><span class="t">${esc(m.title)}</span><span class="s">${esc(line(m))}</span></span>${icon("chevR", "chev")}</button>`;
}
function thingBody(n, more = {}) {
  const up = chain(n);
  const r = roll(n), video = madeVideo(n);
  const facts = [
    n.kind === "post" && n.account ? `${platName(n.platform)} ${n.account}` : "",
    n.kind === "post" && n.views != null ? `${num(n.views)} views` : "",
    n.kind === "project" && n.last_change ? `Last moved ${fmtDate(String(n.last_change).slice(0, 10))}` : "",
    n.kind === "asset" && n.rights ? `Rights: ${n.rights}` : "",
    r ? rollText(r, { noProjects: n.kind === "project" }) : "",
  ].filter(Boolean);
  const groups = connections(n);
  return `${up.length ? `<nav class="gr-crumbs" aria-label="Where it sits">${up.map((p) => `<button data-node="${esc(p.id)}">${esc(p.title)}</button>`).join(`<span aria-hidden="true">›</span>`)}</nav>` : ""}
    <p class="gr-kind">${esc(KIND[n.kind] || n.kind)}</p>
    ${n.d ? `<p class="gr-desc">${esc(n.d)}</p>` : ""}
    ${facts.length ? `<p class="gr-facts">${facts.map(esc).join(" · ")}</p>` : ""}
    <div class="gr-acts">
      ${video ? `<button class="btn primary" data-video="${esc(video)}">Open the video</button>` : ""}
      ${n.url ? `<a class="btn primary" href="${esc(n.url)}" target="_blank" rel="noopener">Open the post</a>` : ""}
      ${groups.length ? `<button class="btn" data-map>${more.map ? "Hide the map" : "Show the map"}</button>` : ""}
    </div>
    ${more.map ? `<div class="gr-map" id="grMap" data-nodrag role="img" aria-label="A map of what ${esc(n.title)} connects to"></div><p class="gr-hint">Tap a dot to open it.</p>` : ""}
    ${groups.length ? groups.map(([label, items]) => {
      const all = more.open?.has(label), shown = all ? items : items.slice(0, 8);
      return `<section class="gr-conn"><h3 class="label">${esc(label)} <span>${items.length}</span></h3><div class="group">${shown.map(itemRow).join("")}</div>${items.length > shown.length ? `<button class="btn plain" data-all="${esc(label)}">Show all ${items.length}</button>` : ""}</section>`;
    }).join("") : `<p class="gr-none">Nothing connects to this yet.</p>`}`;
}
function openThing(id) {
  const n = node(id);
  if (!n) return;
  const state = { map: false, open: new Set() };
  const draw = (sh, m) => {
    $(".head h2", sh).textContent = m.title;
    $(".scroll", sh).innerHTML = thingBody(m, state);
    $(".scroll", sh).scrollTop = 0;
    wire(sh, m);
    if (state.map) drawMap($("#grMap", sh), m, (to) => { const t = node(to); if (t && t.id !== m.id) { cur = t; draw(sh, t); } });
  };
  let cur = n;
  const wire = (sh, m) => {
    $$("[data-node]", sh).forEach((b) => b.onclick = () => { const t = node(b.dataset.node); if (t) { cur = t; state.open = new Set(); draw(sh, t); } });
    $$("[data-all]", sh).forEach((b) => b.onclick = () => { state.open.add(b.dataset.all); draw(sh, m); });
    const mp = $("[data-map]", sh); if (mp) mp.onclick = () => { state.map = !state.map; draw(sh, m); };
    const v = $("[data-video]", sh); if (v) v.onclick = () => { closeSheet(); location.hash = `#/make?project=${encodeURIComponent(v.dataset.video)}`; };
  };
  const sh = openSheet({ title: n.title, body: thingBody(n, state), mount: (s) => wire(s, n) });
  return sh;
}

/* ---------- The map: the thing in the middle, its neighbours round it (at most 60), coloured by kind */
let cyLib = null;
async function drawMap(el, n, onTap) {
  if (!el) return;
  el.innerHTML = `<p class="gr-hint">Drawing…</p>`;
  try { cyLib = cyLib || (await import("/vendor/cytoscape.esm.min.js")).default; }
  catch { el.innerHTML = `<p class="gr-none">The map couldn't load. The lists below show the same connections.</p>`; return; }
  const css = getComputedStyle(document.documentElement), v = (k, d) => css.getPropertyValue(k).trim() || d;
  // One accent (amber) for projects and goals, as on the board; topics and groups in the label colour, the rest quiet.
  const tone = { project: v("--signal", "#f0a83c"), goal: v("--signal", "#f0a83c"), topic: v("--label", "#eee"), group: v("--label", "#eee") };
  const near = [...(G.out.get(n.id) || []).map(([rel, b]) => [rel, n.id, b]), ...(G.inn.get(n.id) || []).map(([rel, a]) => [rel, a, n.id])];
  if (n.parent && !near.some(([, a, b]) => a === n.parent || b === n.parent)) near.unshift(["part_of", n.id, n.parent]);
  // Keep the varied neighbours: at most 12 of one relation, 60 in all, the rest named in the lists.
  const per = new Map(), keep = [];
  for (const e of near) { const c = per.get(e[0]) || 0; if (c < 12 && keep.length < 60) { keep.push(e); per.set(e[0], c + 1); } }
  const ids = new Set([n.id, ...keep.flatMap(([, a, b]) => [a, b])]);
  const short = (t) => t.length > 26 ? t.slice(0, 25) + "…" : t;
  const els = [...ids].map(node).filter(Boolean).map((m) => ({ data: { id: m.id, label: short(m.title), kind: m.kind, me: m.id === n.id ? 1 : 0 } }))
    .concat(keep.filter(([, a, b]) => node(a) && node(b)).map(([rel, a, b], i) => ({ data: { id: `e${i}`, source: a, target: b, rel } })));
  el.innerHTML = "";
  const cy = cyLib({
    container: el, elements: els, userZoomingEnabled: true, boxSelectionEnabled: false, autoungrabify: true, minZoom: .3, maxZoom: 2.5,
    layout: { name: "concentric", concentric: (x) => x.data("me") ? 2 : 1, levelWidth: () => 1, minNodeSpacing: 18, animate: false, padding: 16 },
    style: [
      { selector: "node", style: { "background-color": (x) => tone[x.data("kind")] || v("--label-2", "#9a9a9a"), width: 14, height: 14, label: "data(label)",
        color: v("--label", "#eee"), "font-size": 13, "font-family": v("--font", "system-ui"), "text-valign": "bottom", "text-margin-y": 4,
        "text-wrap": "ellipsis", "text-max-width": 120, "text-background-color": v("--ground", "#0a0a0c"), "text-background-opacity": .7, "text-background-padding": 2 } },
      { selector: "node[me = 1]", style: { width: 26, height: 26, "border-width": 3, "border-color": v("--label", "#fff"), "font-weight": 600, "font-size": 15 } },
      { selector: "edge", style: { width: 1, "line-color": v("--hairline", "#333"), "curve-style": "straight", opacity: .9 } },
    ],
  });
  cy.on("tap", "node", (e) => onTap(e.target.id()));
}

/* ---------- Lists: strays and not reused */
function openList(section, key) {
  const L = G.sum[section]?.[key];
  if (!L) return;
  const items = (L.items || []).map((i) => ({ i, n: node(i.id) }));
  const body = `${L.what ? `<p class="gr-desc">${esc(L.what)}.</p>` : ""}
    ${L.count > items.length ? `<p class="gr-hint">${num(L.count)} in all; the first ${items.length} are shown. The rest are on the Mac: python3 -m tools.workspace.graph ${section} --list ${esc(key)}</p>` : ""}
    <div class="group">${items.map(({ i, n }) => n ? `<button class="row tap" data-node="${esc(n.id)}"><span class="main"><span class="t">${esc(n.title)}</span><span class="s">${esc([i.why, i.days != null ? `${i.days} days` : "", line(n)].filter(Boolean).join(" · "))}</span></span>${icon("chevR", "chev")}</button>`
      : `<div class="row"><span class="main"><span class="t">${esc(i.title || i.id)}</span>${i.why ? `<span class="s">${esc(i.why)}</span>` : ""}</span></div>`).join("")}</div>`;
  openSheet({ title: LIST_LABEL[key] || key.replace(/_/g, " "), sub: `${num(L.count)}`, body, mount: (sh) => $$("[data-node]", sh).forEach((b) => b.onclick = () => openThing(b.dataset.node)) });
}

/* ---------- The page */
let query = "";
let openGroups = new Set();
let goalPick = "";
function goalRow(g) {
  const pct = Math.min(100, (g.progress || 0) * 100), r = g.rollup || {};
  return `<button class="gr-goal${goalPick === g.id ? " on" : ""}" data-goal="${esc(g.id)}" aria-expanded="${goalPick === g.id}">
    <span class="gr-goal-h">${platDot(g.platform)}<b>${esc(platName(g.platform))}</b><span class="num">${g.followers != null ? num(g.followers) : "–"} <small>of ${num(g.target)}</small></span></span>
    <span class="gr-bar" aria-hidden="true"><i style="width:${pct.toFixed(1)}%"></i></span>
    <span class="gr-goal-s">${esc([`${(pct).toFixed(1)}%`, many(r.posts || 0, "post"), r.views ? `${num(r.views)} views` : "", g.measured_at ? `counted ${fmtDate(String(g.measured_at).slice(0, 10))}` : ""].filter(Boolean).join(" · "))}</span>
  </button>${goalPick === g.id ? goalDetail(g) : ""}`;
}
function goalDetail(g) {
  const rows = Object.entries(g.by_group || {}).filter(([, r]) => r.posts).sort((a, b) => b[1].views - a[1].views || b[1].posts - a[1].posts);
  const top = Math.max(1, ...rows.map(([, r]) => r.views));
  const noViews = !rows.some(([, r]) => r.views);
  return `<div class="gr-goal-d">
    <p class="gr-hint">${noViews ? "Posts here carry no view counts, so this shows posts per topic group." : "Where its views came from, by topic group."}</p>
    ${rows.map(([name, r]) => { const gid = [...G.nodes.values()].find((n) => n.kind === "group" && n.title === name)?.id;
      return `<button class="gr-split" ${gid ? `data-node="${esc(gid)}"` : "disabled"}><span class="gr-split-h"><span>${esc(name)}</span><span class="num">${noViews ? many(r.posts, "post") : `${num(r.views)}`}</span></span>
        <span class="gr-bar thin" aria-hidden="true"><i style="width:${((noViews ? r.posts / Math.max(...rows.map(([, x]) => x.posts)) : r.views / top) * 100).toFixed(1)}%"></i></span>
        <span class="gr-goal-s">${noViews ? many(r.projects, "project") : `${many(r.posts, "post")} · ${many(r.projects, "project")}`}</span></button>`; }).join("")}
    ${g.untagged_views ? `<p class="gr-hint">${num(g.untagged_views)} views came from posts whose project has no topic yet.</p>` : ""}
  </div>`;
}
function hierarchy() {
  const groups = [...G.nodes.values()].filter((n) => n.kind === "group").sort((a, b) => (roll(b)?.views || 0) - (roll(a)?.views || 0));
  const topicsOf = (g) => (G.kids.get(g.id) || []).map(node).filter((n) => n?.kind === "topic").sort((a, b) => (roll(b)?.views || 0) - (roll(a)?.views || 0) || (roll(b)?.projects || 0) - (roll(a)?.projects || 0));
  return groups.map((g) => {
    const on = openGroups.has(g.id), topics = topicsOf(g);
    return `<div class="gr-tree">
      <button class="row tap gr-g" data-group="${esc(g.id)}" aria-expanded="${on}"><span class="main"><span class="t">${esc(g.title)}</span><span class="s">${esc(`${topics.length} topics · ${rollText(roll(g))}`)}</span></span>${icon(on ? "up" : "chevR", "chev")}</button>
      ${on ? `<div class="gr-topics">${topics.map((t) => `<button class="row tap" data-node="${esc(t.id)}"><span class="main"><span class="t">${esc(t.title)}</span><span class="s">${esc(rollText(roll(t)) || "Nothing yet")}</span></span>${icon("chevR", "chev")}</button>`).join("")}
        <button class="row tap gr-open" data-node="${esc(g.id)}"><span class="main"><span class="t">Open ${esc(g.title)}</span></span>${icon("chevR", "chev")}</button></div>` : ""}
    </div>`;
  }).join("");
}
function listRows(section) {
  const L = G.sum[section] || {};
  return Object.entries(L).filter(([, v]) => v.count).sort((a, b) => b[1].count - a[1].count)
    .map(([k, v]) => `<button class="row tap" data-list="${esc(section)}:${esc(k)}"><span class="main"><span class="t">${esc(LIST_LABEL[k] || k.replace(/_/g, " "))}</span>${v.what ? `<span class="s">${esc(v.what)}</span>` : ""}</span><span class="v">${num(v.count)}</span>${icon("chevR", "chev")}</button>`).join("")
    || `<div class="row"><span class="main"><span class="t">Nothing on these lists</span></span></div>`;
}
function results() {
  const hits = find(query);
  if (!words(query).length) return "";
  return hits.length ? `<div class="group gr-results">${hits.slice(0, SHOWN).map(itemRow).join("")}</div>` : `<p class="gr-none">Nothing matches "${esc(query)}". Try fewer words.</p>`;
}
function render() {
  const g = graph();
  if (!g) return `<div class="large"><h1>Graph</h1></div><div class="empty">${icon("graph")}<p>The graph hasn't come in yet. The Mac sends it with its hourly sync.</p></div>`;
  const c = g.sum.counts?.nodes || {};
  return `<div class="large"><h1>Graph</h1></div>
    <p class="tasks-lede">Everything we've made and how it connects, with your goals at the top. ${num(c.project || 0)} projects, ${num(c.post || 0)} posts, ${num(c.idea || 0)} ideas, ${num(c.asset || 0)} assets.${g.complete ? "" : " Some of it is still arriving."}</p>
    <input class="field gr-find" type="search" placeholder="Find a video, topic, person, idea…" aria-label="Find in the graph" value="${esc(query)}" autocomplete="off" enterkeyhint="search">
    <div id="grResults">${results()}</div>
    <section class="section"><h2>Goals</h2><div class="gr-goals">${(g.sum.goals || []).map(goalRow).join("")}</div></section>
    <section class="section"><h2>By topic</h2><p class="gr-hint">Topic groups, their topics and what each added up to. Tap a group to open it.</p><div class="group">${hierarchy()}</div></section>
    <section class="section"><h2>Strays <small>connect to nothing they should</small></h2><div class="group">${listRows("strays")}</div></section>
    <section class="section"><h2>Not reused <small>made once, could go further</small></h2><div class="group">${listRows("unused")}</div></section>
    <p class="gr-hint">Built ${esc(g.sum.as_of ? new Date(g.sum.as_of).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "")} from the workspace's own files.${g.sum.memory_layer === false ? " Memory notes weren't on the machine that built it." : ""}</p>
    <div style="margin:0 0 var(--s4)">${freshLine()}</div>`;
}
function mount(root) {
  const f = $(".gr-find", root);
  if (f) {
    f.oninput = () => { query = f.value; const r = $("#grResults", root); r.innerHTML = results(); $$("[data-node]", r).forEach((b) => b.onclick = () => openThing(b.dataset.node)); };
    if (query && document.activeElement !== f && root.dataset.focus) f.focus();
  }
  $$("[data-node]", root).forEach((b) => b.onclick = () => openThing(b.dataset.node));
  $$("[data-group]", root).forEach((b) => b.onclick = () => { const id = b.dataset.group; openGroups.has(id) ? openGroups.delete(id) : openGroups.add(id); redraw(root); });
  $$("[data-goal]", root).forEach((b) => b.onclick = () => { goalPick = goalPick === b.dataset.goal ? "" : b.dataset.goal; redraw(root); });
  $$("[data-list]", root).forEach((b) => b.onclick = () => { const [s, k] = b.dataset.list.split(":"); openList(s, k); });
}
/** Redraw in place (a group opened, a goal picked) without losing the scroll position or the search box's focus. */
function redraw(root) { const y = scrollY; root.innerHTML = render(); mount(root); scrollTo(0, y); }

registerView({ id: "graph", title: "Graph", render, mount, selfRendering: true,
  refresh: (root) => { if (!root.contains(document.activeElement) || document.activeElement === document.body) redraw(root); },
  lead: () => `<button class="gbtn icon" data-graph-back aria-label="Back">${icon("chevL")}</button>`,
  mountBar: (bar) => { const b = bar.querySelector("[data-graph-back]"); if (b) b.onclick = () => window.studioBack("#/more"); } });
registerMoreRow({ id: "graph", group: "Find", title: "Graph", icon: "graph", tint: "#2f7d5b", href: "#/graph",
  subtitle: () => { const s = doc("graph", "summary"); const ig = (s?.goals || []).find((g) => g.platform === "instagram");
    return s ? `Goals, topics and what connects${ig?.followers != null ? ` · Instagram ${num(ig.followers)} of ${num(ig.target)}` : ""}` : "Goals, topics and what connects"; } });
