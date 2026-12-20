// Inbox: everything waiting on the creator, one card per decision, one main button per card.
// Cards come from two places:
//   1. Derived here from data Studio already has: something broke (a silent writer, a routine problem, a failed
//      request, a post waiting for a one-word confirm), approvals (#40: this week's posts, still-OK checks), ready to
//      post, a cut ready for notes (#43's cuts), a lane for a fresh pick, new ideas (Make, Later, No).
//      Never "did you post this?" (the creator, 2026-11-23: "why do u constantly have me asking have i posted this"): a post
//      whose time has passed is found on its platform by the Mac (content-agent detect_posts.py), and one it can't
//      find goes to the agent's own log, not to the creator.
//   2. The `inbox` collection, written by machine writers for anything else that needs him (approvals, asks, trial
//      winners, the 9:00 "decided for you" card). Contract in DESIGN.md#inbox-cards: the card names the document its
//      buttons write, and it leaves the Inbox once that document exists.
import { $, $$, S, list, doc, docs, esc, num, icon, plat, platName, firstImg, fmtDate, fmtTime, safeId, save, attempt, registerView, rerender, go, openSheet, closeSheet, freshLine, openFreshness, toast, isAgentsBoardEnabled } from "../app.js";
import { openGroup, groupPieces, markOf, queuedOf, isVertical } from "./piece.js";
import { approvalCards } from "./approvals.js";
import { teamCount } from "./team.js";
import { FORMAT, fmts, stateOf, decide, setLane, openIdea, laneOf as laneOfIdea } from "./ideas.js";

const KINDS = {
  broken: { k: "broken", icon: "warn", label: "Something broke", section: "Something broke" },
  ready: { k: "ready", icon: "send", label: "Ready to post", section: "Ready to post" },
  cut: { k: "cut", icon: "scissors", label: "Cut ready for notes", section: "Cuts to review" },
  ask: { k: "ask", icon: "bell", label: "Needs your OK", section: "Needs your OK" },
  winner: { k: "ready", icon: "trophy", label: "Trial winner", section: "Trial winners" },
  decided: { k: "lane", icon: "agent", label: "Decided for you", section: "From your agent" },
  weekly: { k: "lane", icon: "week", label: "Your week", section: "From your agent" },
  lane: { k: "lane", icon: "lane", label: "Pick a lane", section: "Lanes for new picks" },
  idea: { k: "idea", icon: "bulb", label: "New idea", section: "New ideas" },
};
const BLOCKING = new Set(["broken", "ask", "ready", "cut"]);
const ORDER = ["Something broke", "Needs your OK", "Ready to post", "Cuts to review", "From your agent", "Trial winners", "Lanes for new picks", "New ideas"];
const SHOW = 4;
const expanded = new Set();

/* ---------- Ideas, lanes: the Ideas view owns them (views/ideas.js); the Inbox shows what's new and fresh picks */
const decided = (i) => stateOf(i) !== "new";
const laneOf = (r) => laneOfIdea(r.id, r.lane);
// A lane card only for a pick from the last two weeks: older picks wait, sorted, in Ideas (Picked) and Make's Up next.
const FRESH_PICK_DAYS = 14;
// New ideas in the Inbox: only the last ten days' (older ones wait on the Ideas screen, so the badge means news).
const FRESH_IDEA_DAYS = 10;
const freshIdea = (i) => !i.added || Date.now() - new Date(i.added).getTime() < FRESH_IDEA_DAYS * 864e5;
const freshPick = (r) => r.picked_at && Date.now() - new Date(r.picked_at).getTime() < FRESH_PICK_DAYS * 864e5;

/* ---------- Building the cards */
function brokenCards() {
  const out = [];
  (S.fresh?.writers || []).filter((w) => w.silent).forEach((w) => out.push({
    id: "w:" + w.writer, kind: "broken", title: `${w.writer === "mac-sync" ? "The Mac's sync" : w.writer === "ideas-run" ? "The ideas run" : w.writer} stopped sending data`,
    what: `Last heard from ${Math.round(w.age_s / 3600)} hours ago`, main: { label: "See details", run: openFreshness },
  }));
  const h = doc("meta", "health")?.routines;
  if (h && h.passed === false) {
    const bits = [h.missing?.length && `${h.missing.length} missing`, h.changed?.length && `${h.changed.length} changed`, h.error].filter(Boolean).join(", ");
    out.push({ id: "health", kind: "broken", title: "A scheduled routine needs fixing", what: bits || "The routine check failed", main: { label: "See what's wrong", run: () => openSheet({ title: "Routines", body: `<div class="group">${[...(h.missing || []).map((r) => [r, "Missing on the Mac"]), ...(h.changed || []).map((r) => [r, "Changed since it was installed"])].map(([r, s]) => `<div class="row"><span class="main"><span class="t">${esc(r)}</span><span class="s">${esc(s)}</span></span></div>`).join("") || `<div class="row"><span class="main"><span class="t">${esc(h.error || "The check failed")}</span></span></div>`}</div><p class="label" style="margin:0;font-weight:400">Fix it in a session on the Mac: <b>routines sync</b>.</p>` }) } });
  }
  const req = doc("requests", "ideas-run");
  if (req?.status === "failed") out.push({ id: "req:ideas-run", kind: "broken", title: "The ideas run couldn't start", what: req.error || "The Mac couldn't start it", main: { label: "Ask again", run: () => attempt("Asked. It starts at the next hourly check.", () => save("requests", "ideas-run", { kind: "ideas-run", status: "requested", requested_at: new Date().toISOString() })) } });
  return out;
}

// Ready to post: a piece with its post ready and no queue entry, whose time hasn't passed. Once its time has passed
// it is the Mac's job to find it live (or log that it isn't), never a question for the creator.
function postCards() {
  const now = Date.now();
  const past = (p) => p.date && new Date(`${p.date}T${p.time || "23:59"}`).getTime() < now;
  const ready = list("pieces").filter((p) => ["ready", "approved"].includes(p.status) && !markOf(p) && !queuedOf(p) && !past(p) && !p.check);
  // a stand-alone post written for two platforms is one card ("X, LinkedIn"), not one per platform
  const byPost = new Map(), rest = [];
  ready.forEach((p) => { if (!String(p.project).startsWith("POST-")) return rest.push(p); const k = p.project + "|" + (p.date || ""); byPost.has(k) ? byPost.get(k).push(p) : byPost.set(k, [p]); });
  return [...byPost.values(), ...groupPieces(rest)].map((g) => {
    const p = g[0];
    // the post's own name first: "X post" alone says nothing when six of them wait (the creator, 2026-12-17)
    return { id: "ready:" + g.map((x) => x.id).join(","), kind: "ready", title: p.title || p.label, project: p.project, img: firstImg(p), vertical: isVertical(p) || p.media?.aspect === "free",   // a chart is tall: the upright thumb shows more of it
      what: `${g.map((x) => platName(x.platform)).join(", ")}${p.date ? " · for " + fmtDate(p.date) : " · no date yet"}`,
      main: { label: "Review and post", run: () => openGroup(g) }, open: () => openGroup(g) };
  });
}

// Cuts ready for notes (#43): an item's latest cut that the creator hasn't sent notes on and isn't being fixed. A series'
// cuts come as one card with its parts in order ("Part 5 of 8"), each a row with a still that opens it in Make.
function cutCards() {
  const cuts = docs("cuts"), sent = list("cutnotes");
  // a parked video does not ask: its cut waits on its own page until the video moves again
  const parked = (p) => !!window.StudioMake?.isParked?.(p);
  const rows = list("make").filter((p) => p.stage !== "live" && !parked(p)).map((p) => {
    const c = (p.cuts || []).map((id) => cuts[id] && { id, ...cuts[id] }).find(Boolean);
    const cutApprovedTap = doc("requests", `gate-${p.id}-rough_cut`);
    // a cut he already approved (or just tapped Approve on) is not a question
    if (!c || p.cut_approved || (cutApprovedTap && cutApprovedTap.status !== "failed") || sent.some((n) => n.cut === c.id)) return null;
    if ((c.notes || []).some((n) => n.version === c.version && n.status === "open")) return null;
    const s = p.series;
    return { id: c.id, project: p.id, title: p.title, img: p.media?.url, series: s,
      part: s && s.part ? `Part ${s.part}${s.of ? " of " + s.of : ""}` : null,
      what: `Cut ${c.version} · ${(c.beats || []).length || "its"} beats · ${mins(c.duration)}`,
      run: () => go("make", { project: p.id }) };
  }).filter(Boolean);
  const bySeries = new Map(), alone = [];
  rows.forEach((r) => (r.series ? (bySeries.get(r.series.id) || bySeries.set(r.series.id, []).get(r.series.id)).push(r) : alone.push(r)));
  const cards = [...bySeries.values()].map((rs) => {
    rs.sort((a, b) => (a.series.part ?? 99) - (b.series.part ?? 99));
    const s = rs[0].series;
    return { id: "cuts:" + s.id, kind: "cut", title: s.title, rows: rs, count: rs.length,
      what: `${rs.length} cut${rs.length === 1 ? "" : "s"} to review${s.of ? ` · series of ${s.of}` : ""}` };
  }).sort((a, b) => b.count - a.count);
  if (alone.length) cards.push({ id: "cuts:other", kind: "cut", title: cards.length ? "Not in a series" : "Cuts to review", rows: alone, count: alone.length,
    what: `${alone.length} cut${alone.length === 1 ? "" : "s"} to review` });
  return cards;
}
// The content board's side of things (Agent tasks): what only the creator can do, as one card that can wait; a task an agent
// blocked for him is a question, so it sits with the things that block.
function teamCards() {
  if (!isAgentsBoardEnabled()) return [];
  const b = doc("meta", "board");
  if (!b) return [];
  const out = [], stuck = (b.tasks || []).filter((t) => t.state === "blocked"), n = teamCount() - stuck.length;
  const line = (t) => String(t.text || "").split("\n")[0];
  stuck.forEach((t) => out.push({ id: "team:" + t.id, kind: "ask", title: line(t), what: `${t.holder || "An agent"} is stuck and needs you`, main: { label: "Open it", run: () => go("team") } }));
  if (n > 0) out.push({ id: "team:mine", kind: "decided", count: n, title: `${n} thing${n === 1 ? "" : "s"} only you can do`, what: line((b.for_sid || [])[0] || {}), main: { label: "Open them", run: () => go("team") } });
  return out;
}
const mins = (t) => { t = Math.round(Number(t) || 0); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}` };

/* Machine-written cards (contract: DESIGN.md#inbox-cards) */
const MKIND = { approval: "ask", ask: "ask", "trial-winner": "winner", "cut-ready": "cut", broken: "broken", decided: "decided", weekly: "weekly" };
const stamp = (c, a) => ({ ...(a.body || {}), card: c.id, answer: a.label, answered_at: new Date().toISOString() });
// An approval goes through #40's tap endpoint (approvals aren't plain writes); anything else writes the creator's document.
const writeOf = (c, a) => async () => a.approve ? window.studio.approve(a.approve) : save(a.collection, a.doc_id, stamp(c, a));
const openPieces = (ids) => { const g = list("pieces").filter((p) => ids.includes(p.id)); return g.length ? openGroup(g) : go("calendar"); };
function machineCards() {
  return list("inbox").filter((c) => {
    if (c.resolved_at || (c.expires_at && new Date(c.expires_at) < new Date())) return false;
    const t = c.answered_by || c.action;
    return !(t?.collection && t?.doc_id && doc(t.collection, t.doc_id));
  }).map((c) => {
    const o = c.open || {};
    const openIt = o.route ? () => go(o.route, o.params) : o.url ? () => window.open(o.url, "_blank", "noopener") : o.pieces ? () => openPieces(o.pieces) : () => openMachine(c);
    const hasOpen = o.route || o.url || o.pieces;
    const main = c.action ? { label: c.action.label, run: writeOf(c, c.action), done: c.action.done || "Saved." }
      : c.choose ? { label: c.choose.label || "Choose", run: () => openMachine(c) }
      : { label: o.label || (hasOpen ? "Open" : c.items?.length || c.sections?.length ? "Read it" : "See details"), run: openIt };
    return {
      id: "m:" + c.id, kind: MKIND[c.kind] || "ask", title: c.title, what: c.what || c.subtitle || "", detail: c.detail, img: c.media?.url, vertical: c.media?.aspect === "9x16",
      main, others: (c.others || []).map((a) => ({ label: a.label, run: writeOf(c, a), done: a.done || "Saved." })), open: () => openMachine(c),
    };
  });
}
// The card's sheet: the whole text, its parts (the Sunday summary), its items (yesterday's decisions, each with its
// undo), its choices (a hook line for a re-edit) and the same buttons as the card.
const undoState = (it) => { const r = it.undo && doc(it.undo.collection, it.undo.doc_id); return it.undone ? "Undone" : r?.status === "failed" ? "Couldn't undo" : r ? "Undo asked" : ""; };
function openMachine(c) {
  const acts = [c.action, ...(c.others || [])].filter(Boolean);
  const body = () => `${c.media?.url ? `<div class="media${c.media.aspect === "9x16" ? " v" : ""}"><img src="${esc(c.media.url)}" alt=""></div>` : ""}
    ${c.detail ? `<p class="cap open">${esc(c.detail)}</p>` : ""}
    ${(c.sections || []).map((s) => `<div class="stack"><span class="label">${esc(s.title)}</span><div class="group">${(s.lines || []).map((l) => `<div class="row"><span class="main"><span class="t wrap">${esc(l)}</span></span></div>`).join("")}</div></div>`).join("")}
    ${(c.items || []).length ? `<div class="group">${c.items.map((it, n) => { const st = undoState(it); return `<div class="row"><span class="main"><span class="t wrap">${esc(it.title || it)}</span>${it.what ? `<span class="s wrap">${esc(it.what)}</span>` : ""}</span>${st ? `<span class="pill">${esc(st)}</span>` : it.undo ? `<button class="btn" data-undo="${n}" style="flex:none">${icon("undo")}Undo</button>` : ""}</div>`; }).join("")}</div>` : ""}
    ${c.choose ? `<div class="stack">${c.choose.hint ? `<span class="label" style="font-weight:400">${esc(c.choose.hint)}</span>` : ""}${(c.choose.options || []).map((op, n) => `<button class="btn wide choice" data-choice="${n}">${esc(op.label)}</button>`).join("")}</div>` : ""}
    ${acts.length ? `<div class="stack">${acts.map((a, n) => `<button class="btn wide${n === 0 && c.action ? " primary" : ""}" data-act="${n}">${esc(a.label)}</button>`).join("")}</div>` : ""}`;
  const wire = (sh) => {
    $$("[data-undo]", sh).forEach((b) => b.onclick = async () => { const it = c.items[+b.dataset.undo]; b.disabled = true;
      if (!(await attempt("Undo asked. It's put back at the next hourly check.", () => save(it.undo.collection, it.undo.doc_id, stamp(c, { ...it.undo, label: "Undo" }))))) b.disabled = false; });
    $$("[data-choice]", sh).forEach((b) => b.onclick = async () => { const op = c.choose.options[+b.dataset.choice]; b.disabled = true;
      if (await attempt(c.choose.done || "Saved.", () => save(c.choose.collection, c.choose.doc_id, { ...stamp(c, { body: c.choose.body, label: op.label }), [c.choose.field || "pick"]: op.value ?? op.label }))) closeSheet(); else b.disabled = false; });
    $$("[data-act]", sh).forEach((b) => b.onclick = async () => { const a = acts[+b.dataset.act]; b.disabled = true;
      if (await attempt(a.done || "Saved.", writeOf(c, a))) closeSheet(); else b.disabled = false; });
  };
  openSheet({ title: c.title, sub: esc(c.what || ""), body: body(), mount: wire, refresh: (sh) => { $(".scroll", sh).innerHTML = body(); wire(sh); } });
}

// A tap of the creator's that the hourly check couldn't apply (an undo, a level change, a trial answer): say why, offer it again.
const REQ_WORDS = { undo: "An undo couldn't be applied", autonomy: "A level change couldn't be applied", "trial-answer": "Your trial reel answer couldn't be recorded", learning: "Your answer on a proposed rule couldn't be recorded", seen: "A card couldn't be cleared", make: "Your Start making ask didn't reach the content board", "board-done": "Your Done didn't reach the content board", "board-task": "Your task didn't reach the content board", gate: "Your answer on a video didn't go through" };
// A video waiting on his answer on the angle, the script or the visual plan: the card opens the page where he approves
// it or asks for changes (2026-12-20). It leaves once he has tapped one.
const GATE_SAYS = { topic_and_angle: "Approve the angle, or ask for changes", script: "Approve the script, or ask for changes", visual_direction: "Approve the visual plan, or ask for changes" };
function gateCards() {
  return list("make").filter((p) => {
    if (!p.gate || !GATE_SAYS[p.gate.key]) return false;
    const tap = doc("requests", `gate-${p.id}-${p.gate.key}`);
    return !tap || tap.status === "failed";
  }).map((p) => ({
    id: "gate:" + p.id, kind: "ask", title: p.title, what: GATE_SAYS[p.gate.key],
    main: { label: "Open it", run: () => go("make", { project: p.id }) }, open: () => go("make", { project: p.id }),
  }));
}
const BOARD_REQ_KINDS = new Set(["make", "board-done", "board-cancel", "board-task"]);
function failedRequestCards() {
  return list("requests").filter((r) => r.status === "failed" && r.id !== "ideas-run" && r.kind && (isAgentsBoardEnabled() || !BOARD_REQ_KINDS.has(r.kind))).map((r) => ({
    id: "req:" + r.id, kind: "broken", title: REQ_WORDS[r.kind] || "One of your taps couldn't be applied", what: r.answer ? `You tapped ${r.answer}` : r.title || "", detail: r.error || "The hourly check couldn't apply it.",
    main: { label: "Try again", run: () => { const { id, status, error, started_at, ...rest } = r; return save("requests", r.id, { ...rest, status: "requested", requested_at: new Date().toISOString() }); }, done: "Asked again. It's applied at the next hourly check." },
  }));
}

function laneCards() {
  return list("slate").filter((r) => !laneOf(r) && freshPick(r) && stateOf({ id: r.id, status: "make" }) === "picked").map((r) => ({
    id: "lane:" + r.id, kind: "lane", title: r.title, what: `Priority ${Math.round(r.score || 0)} of 100${(r.why || []).length ? " · " + r.why.slice(0, 2).join(", ") : ""}`,
    main: { label: "Next", run: () => setLane(r.id, "next"), done: "In your Next lane." },
    others: [{ label: "Soon", run: () => setLane(r.id, "soon"), done: "In Soon." }, { label: "Backlog", run: () => setLane(r.id, "backlog"), done: "In the backlog." }],
  }));
}
function ideaCards() {
  return list("ideas").filter((i) => !decided(i) && freshIdea(i)).sort((a, b) => (b.demand || 0) - (a.demand || 0)).map((i) => ({
    id: "idea:" + i.id, kind: "idea", title: i.title, detail: i.angle, what: fmts(i).map((f) => FORMAT[f] || f).join(", "),
    main: { label: "Make", run: () => decide(i, "make"), done: "Picked. It joins Up next within the hour." },
    others: [{ label: "Later", run: () => decide(i, "later"), done: "Set aside for later." }, { label: "No", run: () => decide(i, "no"), done: "Passed." }],
    open: () => openIdea(i),
  }));
}
export function allCards() {
  const appr = approvalCards();
  return [...brokenCards(), ...failedRequestCards(), ...appr.filter((c) => c.kind === "broken"), ...appr.filter((c) => c.kind !== "broken"), ...machineCards(), ...gateCards(), ...teamCards(), ...postCards(), ...cutCards(), ...laneCards(), ...ideaCards()];
}

/* ---------- Rendering */
let current = [];
function rowsCardHtml(c, i) {
  return `<article class="card cutlist k-cut${i === 0 ? " next" : ""}" style="--i:${i}" data-card="${esc(c.id)}">
    <div class="cl-head"><h3>${esc(c.title)}</h3><span class="what">${esc(c.what)}</span></div>
    ${c.rows.map((r, n) => `<button class="cl-row" data-row="${n}" aria-label="${esc((r.part ? r.part + ": " : "") + r.title)}">
      <span class="cl-th">${r.img ? `<img src="${esc(r.img)}" alt="" loading="lazy">` : icon("scissors")}</span>
      <span class="cl-b">${r.part ? `<span class="cl-part">${esc(r.part)}</span>` : ""}<span class="cl-t">${esc(r.title)}</span><span class="cl-s">${esc(r.what)}</span></span>
      <span class="cl-go" aria-hidden="true">›</span></button>`).join("")}</article>`;
}

function cardHtml(c, i) {
  if (c.rows) return rowsCardHtml(c, i);
  const K = KINDS[c.kind] || KINDS.ask;
  const glyph = c.img ? `<span class="kind cover${c.vertical ? "" : " wide"}"><img src="${esc(c.img)}" alt="" loading="lazy"></span>` : `<span class="kind">${icon(K.icon)}</span>`;
  return `<article class="card k-${K.k}${i === 0 ? " next" : ""}" style="--i:${i}" data-card="${esc(c.id)}">
    <button class="top" ${c.open ? "data-open" : "tabindex=-1"} aria-label="${esc(c.title)}">${glyph}<span class="body"><h3>${esc(c.title)}</h3>${c.what ? `<span class="what">${esc(c.what)}</span>` : ""}${c.detail ? `<p>${esc(c.detail)}</p>` : ""}</span></button>
    <div class="acts"><button class="btn primary" data-main>${esc(c.main.label)}</button>${(c.others || []).map((o, n) => `<button class="btn" data-other="${n}">${esc(o.label)}</button>`).join("")}</div></article>`;
}

function render() {
  current = allCards();
  const groups = new Map(ORDER.map((s) => [s, []]));
  current.forEach((c) => groups.get((KINDS[c.kind] || KINDS.ask).section).push(c));
  const total = (cs) => cs.reduce((a, c) => a + (c.count || 1), 0);
  let n = 0, split = false;
  const sections = [...groups].filter(([, cs]) => cs.length).map(([title, cs]) => {
    const open = expanded.has(title) || cs.length <= SHOW + 1;
    const shown = open ? cs : cs.slice(0, SHOW);
    // what blocks a video or a post comes first; below the line is what can wait (ideas, lanes, the agent's notes)
    const waits = cs.some((c) => BLOCKING.has(c.kind));
    const line = !waits && !split && n ? `<div class="inbox-split">Can wait</div>` : "";
    if (!waits) split = true;
    return `${line}<section class="section"><h2>${esc(title)}<small class="num">${total(cs)}</small></h2><div class="cards">${shown.map((c) => cardHtml(c, n++)).join("")}</div>
      ${open ? "" : `<button class="btn plain" data-expand="${esc(title)}" style="margin-top:6px">Show all ${cs.length}</button>`}
      ${title === "New ideas" ? `<a class="btn plain" href="#/ideas" style="margin-top:6px">All ideas, older ones too</a>` : ""}</section>`;
  }).join("");
  const empty = S.loaded
    ? `<div class="empty">${icon("check")}<h3>Nothing waits on you</h3><p>New ideas, posts to send and anything that breaks show up here.</p></div>`
    : `<div class="cards"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>`;
  return `<div class="large"><h1>Inbox</h1>${waitingCount() ? `<span class="count">${waitingCount()}</span>` : ""}</div>
    <div style="margin:0 0 var(--s5)">${freshLine()}</div>${sections || empty}`;
}

let linked = null;
function mount(root, params) {
  // #/inbox?card=<inbox document id> (a notification tap) opens that card's sheet, once
  const want = params?.get("card");
  if (want && want !== linked) {
    const c = current.find((x) => x.id === "m:" + want);
    if (c) { linked = want; setTimeout(c.open, 0); }
    else if (S.loaded) { linked = want; toast("That one's already been dealt with, so it's no longer in the Inbox.", 4000); }
  }
  if (!want) linked = null;
  $$("[data-expand]", root).forEach((b) => b.onclick = () => { expanded.add(b.dataset.expand); rerender(); });
  $$("[data-card]", root).forEach((el) => {
    const c = current.find((x) => x.id === el.dataset.card);
    if (!c) return;
    const act = async (a, btn) => {
      if (!a.done) return a.run();          // opens something: no write
      btn.disabled = true;
      el.style.height = el.offsetHeight + "px";
      el.classList.add("leaving");
      try { await a.run(); toast(a.done); }
      catch (e) { el.classList.remove("leaving"); el.style.height = ""; btn.disabled = false; toast(`Not saved: ${e?.message || "Studio didn't answer"}. Try again.`, 5000); }
    };
    if (c.rows) { $$("[data-row]", el).forEach((b) => b.onclick = () => c.rows[+b.dataset.row].run()); return; }
    $("[data-main]", el).onclick = (e) => act(c.main, e.currentTarget);
    $$("[data-other]", el).forEach((b) => b.onclick = (e) => act(c.others[+b.dataset.other], e.currentTarget));
    const o = $("[data-open]", el); if (o) o.onclick = () => c.open();
  });
}

// The Inbox is its own tab (2026-12-18). Its badge counts only what blocks a video or a post (`waitingCards`); the
// board shows that number as one line that leads here, and nothing else of the Inbox.
export const waitingCards = () => allCards().filter((c) => BLOCKING.has(c.kind));
export const kindOf = (c) => KINDS[c.kind] || KINDS.ask;
/** How many things wait on the creator: the tab's badge, the board's line and the Inbox's own count all say this number. */
export const waitingCount = () => waitingCards().reduce((a, c) => a + (c.count || 1), 0);
registerView({ id: "inbox", title: "Inbox", tab: "Inbox", icon: "inbox", render, mount, badge: () => (S.loaded ? waitingCount() : 0) });
