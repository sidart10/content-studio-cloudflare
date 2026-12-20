// Ideas: every idea in one place, by where it stands. New (Make, Later, No), Picked (the creator's Up next order, with his
// lane), Later, Passed. Same documents as the classic page: ideas and slate come from the ideas run's batch; his
// taps write `decisions` and `lanes`, which the hourly check applies to the idea bank.
// Opened from More, from the Inbox's New ideas, and from a row in Make's Up next (window.studioOpenIdea).
import { $, $$, S, list, doc, esc, fmtDate, save, attempt, registerView, rerender, go, openSheet, closeSheet, freshLine, icon, isAgentsBoardEnabled } from "../app.js";

export const FORMAT = { "long-form": "Long video", short: "Short", tutorial: "Tutorial", "x-post": "X post", "linkedin-post": "LinkedIn post", either: "Any format", series: "Series" };
export const PICKABLE = ["long-form", "short", "tutorial", "x-post", "linkedin-post"];
const LANES = [["next", "Next"], ["soon", "Soon"], ["backlog", "Backlog"]];
const LANE_ORDER = { next: 0, soon: 1, none: 2, backlog: 3 };
const VERDICT_STATE = { make: "picked", later: "later", no: "passed" };
const STATUS_STATE = { new: "new", make: "picked", shortlisted: "picked", later: "later", rejected: "passed" };

export const fmts = (i) => (i.formats?.length ? i.formats : i.format ? [i.format] : ["either"]);
export const laneOf = (id, fallback) => doc("lanes", id)?.lane || fallback || null;
/** Where an idea stands now: the creator's own tap (not yet applied) wins over the idea bank's status. */
export const stateOf = (i) => VERDICT_STATE[doc("decisions", i.id)?.verdict] || STATUS_STATE[i.status || "new"] || "other"; // other: in a project, merged
export const decide = (i, verdict, formats) => save("decisions", i.id, { idea: i.id, verdict, note: "", formats: formats || fmts(i).filter((f) => PICKABLE.includes(f)), decided_at: new Date().toISOString() });
export const setLane = (id, lane) => save("lanes", id, { idea: id, lane, decided_at: new Date().toISOString() });

/** "Start making": the creator's ask that an agent begins this pick. The Mac puts it on the content board within the hour. */
export const makeAsk = (id) => doc("requests", `make-${id}`);
export const askToMake = (i, r, note) => save("requests", `make-${i.id}`, { kind: "make", idea: i.id, title: i.title, route: r?.route || null, note: note || "", status: "requested", requested_at: new Date().toISOString() });
const askLine = (q) => q.status === "failed" ? `Couldn't reach the content board: ${q.error || "the Mac couldn't write it"}. Tap to try again.`
  : q.status === "started" && q.holder ? `On the content board: ${q.holder} is working on it.`
  : q.status === "started" ? `On the content board since ${new Date(q.started_at || q.requested_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}, waiting for an agent to pick it up.`
  : "Asked. It goes on the content board within the hour.";
export const startHtml = (i) => {
  if (!isAgentsBoardEnabled()) return "";
  const raw = makeAsk(i.id), task = raw && window.studioTaskForIdea?.(i.id);
  const q = raw && task?.state === "claimed" ? { ...raw, holder: task.holder || "an agent" } : raw, line = q ? `<p class="cap open" role="status">${esc(askLine(q))}</p>` : "";
  if (q && q.status !== "failed") return line;
  return `<div class="stack">${line}<textarea class="field" id="makeNote" rows="2" placeholder="Anything the agent should know (optional)" aria-label="Note for the agent"></textarea><button class="btn primary wide" data-start>Start making</button></div>`;
};

function ideaById(id) {
  const i = doc("ideas", id);
  if (i) return { id, ...i };
  const r = doc("slate", id);
  return r ? { id, title: r.title, angle: r.angle, formats: r.formats, status: "make" } : null;
}

/** The idea's sheet: its angle and evidence, and the choices that fit where it stands. */
export function openIdea(idOrIdea) {
  const i = typeof idOrIdea === "string" ? ideaById(idOrIdea) : idOrIdea;
  if (!i) return;
  const chosen = new Set(fmts(i).filter((f) => PICKABLE.includes(f)));
  const body = () => {
    const st = stateOf(i), r = doc("slate", i.id), lane = laneOf(i.id, r?.lane);
    const why = (r?.why || []).join(", ");
    return `${i.angle ? `<p class="cap open">${esc(i.angle)}</p>` : ""}
      ${st === "picked" ? `<div class="stack"><span class="label">Lane${lane ? "" : " (not sorted yet)"}</span><div class="seg" style="margin:0">${LANES.map(([k, l]) => `<button data-lane="${k}" aria-pressed="${lane === k}">${l}</button>`).join("")}</div></div>`
        : `<div class="stack"><span class="label">Formats</span><div class="hstack">${PICKABLE.map((f) => `<button class="btn" data-f="${f}" aria-pressed="${chosen.has(f)}" style="min-height:40px">${esc(FORMAT[f])}</button>`).join("")}</div></div>`}
      ${st === "picked" ? startHtml(i) : ""}
      <div class="stack">${st !== "picked" ? `<button class="btn primary wide" data-v="make">Make</button>` : ""}
        <div class="hstack" style="flex-wrap:nowrap">${st !== "later" ? `<button class="btn" data-v="later" style="flex:1">${st === "picked" ? "Move to Later" : "Later"}</button>` : ""}${st !== "passed" ? `<button class="btn" data-v="no" style="flex:1">No</button>` : ""}</div></div>
      <dl class="facts">${r?.score != null ? `<dt>Priority</dt><dd>${Math.round(r.score)} of 100${why ? ` · ${esc(why)}` : ""}</dd>` : ""}${i.demand ? `<dt>Demand</dt><dd>${esc(i.demand)}</dd>` : ""}${i.added ? `<dt>Added</dt><dd>${esc(fmtDate(String(i.added).slice(0, 10)))}</dd>` : ""}${i.sid_said ? `<dt>You said</dt><dd>${esc(String(i.sid_said).replace(/^\[[^\]]*\]\s*/, ""))}</dd>` : ""}</dl>
      ${(i.evidence || []).length ? `<div class="stack"><span class="label">Why it's here</span><div class="group">${i.evidence.slice(0, 4).map((e) => `<div class="row"><span class="main"><span class="t wrap">${esc(e.detail || e.kind || "")}</span>${e.source && /^https?:/.test(e.source) ? `<a class="s" href="${esc(e.source)}" target="_blank" rel="noopener">${esc(e.source.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60))}</a>` : ""}</span></div>`).join("")}</div></div>` : ""}`;
  };
  const wire = (sh) => {
    const paint = () => $$("[data-f]", sh).forEach((b) => { const on = chosen.has(b.dataset.f); b.setAttribute("aria-pressed", on); b.style.background = on ? "var(--signal-wash)" : ""; b.style.color = on ? "var(--signal-text)" : ""; });
    paint();
    $$("[data-f]", sh).forEach((b) => b.onclick = () => { chosen.has(b.dataset.f) ? chosen.delete(b.dataset.f) : chosen.add(b.dataset.f); paint(); });
    $$("[data-lane]", sh).forEach((b) => b.onclick = async () => { if (await attempt(`In ${b.textContent}.`, () => setLane(i.id, b.dataset.lane))) closeSheet(); });
    const start = $("[data-start]", sh);
    if (start) start.onclick = async () => {
      start.disabled = true;
      const ok = await attempt("Asked. It goes on the content board within the hour.", () => askToMake(i, doc("slate", i.id), ($("#makeNote", sh)?.value || "").trim()));
      if (ok) closeSheet(); else start.disabled = false;
    };
    $$("[data-v]", sh).forEach((b) => b.onclick = async () => {
      b.disabled = true;
      const ok = await attempt({ make: "Picked. It joins Up next within the hour.", later: "Set aside for later.", no: "Passed." }[b.dataset.v], () => decide(i, b.dataset.v, [...chosen]));
      if (ok) closeSheet(); else b.disabled = false;
    });
  };
  openSheet({ title: i.title, sub: esc(i.source ? `Found by ${i.source === "research" ? "the ideas run" : i.source}` : ""), body: body(), mount: wire, refresh: (sh) => { $(".scroll", sh).innerHTML = body(); wire(sh); } });
}
window.studioOpenIdea = (id) => openIdea(id);

/* ---------- The page */
const TABS = [["new", "New"], ["picked", "Picked"], ["later", "Later"], ["passed", "Passed"]];
function groups() {
  const g = { new: [], picked: [], later: [], passed: [] };
  list("ideas").forEach((i) => g[stateOf(i)]?.push(i));
  g.new.sort((a, b) => (b.demand || 0) - (a.demand || 0));
  const slate = Object.fromEntries(list("slate").map((r) => [r.id, r]));
  const lane = (i) => laneOf(i.id, slate[i.id]?.lane) || "none";
  g.picked.sort((a, b) => (LANE_ORDER[lane(a)] - LANE_ORDER[lane(b)]) || ((slate[b.id]?.score || 0) - (slate[a.id]?.score || 0)));
  g.picked.forEach((i) => { i._lane = lane(i); i._score = slate[i.id]?.score; });
  [g.later, g.passed].forEach((x) => x.sort((a, b) => String(b.added || "").localeCompare(String(a.added || ""))));
  return g;
}

function runLine() {
  const run = doc("meta", "run"), req = doc("requests", "ideas-run");
  const last = run?.date ? `Last ideas run ${esc(fmtDate(run.date, { weekday: "short", month: "short", day: "numeric" }))}` : "No ideas run has reached Studio yet";
  const asked = req && ["requested", "started"].includes(req.status) ? (req.status === "started" ? " · a run is going now" : " · a run is asked for") : "";
  return `<div class="hstack" style="justify-content:space-between;margin:0 0 var(--s4)"><span class="label" style="font-weight:400">${last}${asked}. New ones come Mondays and Thursdays.</span>
    ${asked ? "" : `<button class="btn" data-refresh style="flex:none">${icon("refresh")}Refresh</button>`}</div>`;
}

function newCard(i) {
  return `<article class="card k-idea" data-card="${esc(i.id)}">
    <button class="top" data-open aria-label="${esc(i.title)}"><span class="kind">${icon("bulb")}</span><span class="body"><h3>${esc(i.title)}</h3><span class="what">${esc(fmts(i).map((f) => FORMAT[f] || f).join(", "))}</span>${i.angle ? `<p>${esc(i.angle)}</p>` : ""}</span></button>
    <div class="acts"><button class="btn primary" data-v="make">Make</button><button class="btn" data-v="later">Later</button><button class="btn" data-v="no">No</button></div></article>`;
}
const LANE_LABEL = { next: "Next", soon: "Soon", backlog: "Backlog", none: "Not sorted" };
function row(i, n, tab) {
  const sub = tab === "picked" ? `${esc(fmts(i).map((f) => FORMAT[f] || f).join(", "))}${i._score != null ? ` · priority ${Math.round(i._score)}` : ""}`
    : esc(fmts(i).map((f) => FORMAT[f] || f).join(", "));
  return `<button class="row tap" data-open-id="${esc(i.id)}">${tab === "picked" ? `<span class="v" style="min-width:1.6em">${n + 1}</span>` : ""}<span class="main"><span class="t">${esc(i.title)}</span><span class="s">${sub}</span></span>
    ${tab === "picked" ? `<span class="pill${i._lane === "next" ? " good" : ""}">${LANE_LABEL[i._lane]}</span>` : ""}${icon("chevR", "chev")}</button>`;
}

let tabNow = "new";
function render(params) {
  tabNow = TABS.some(([k]) => k === params.get("tab")) ? params.get("tab") : tabNow;
  const g = groups();
  const seg = `<div class="seg" role="group" aria-label="Ideas">${TABS.map(([k, l]) => `<button data-tab="${k}" aria-pressed="${tabNow === k}">${l}${g[k].length ? ` ${g[k].length}` : ""}</button>`).join("")}</div>`;
  const items = g[tabNow];
  const hint = { new: "Make lines one up for Up next; Later keeps it here; No passes on it.", picked: "Your Up next order: lane first, then priority. Tap one to set its lane.", later: "Set aside. Tap one to make it after all, or pass on it.", passed: "Ideas you said no to. Tap one if you change your mind." }[tabNow];
  const empty = { new: "No new ideas waiting. The next run brings more.", picked: "Nothing picked yet.", later: "Nothing set aside.", passed: "Nothing passed on." }[tabNow];
  const bodyHtml = !S.loaded ? `<div class="cards"><div class="skeleton"></div><div class="skeleton"></div></div>`
    : !items.length ? `<div class="empty">${icon("bulb")}<p>${empty}</p></div>`
    : tabNow === "new" ? `<div class="cards">${items.map(newCard).join("")}</div>`
    : `<div class="group" style="--row-inset:16px">${items.map((i, n) => row(i, n, tabNow)).join("")}</div>`;
  return `<div class="large"><h1>Ideas</h1></div><div style="margin:0 0 var(--s3)">${freshLine()}</div>${S.loaded ? runLine() : ""}${seg}
    <p class="label" style="font-weight:400;margin:0 0 var(--s3)">${hint}</p>${bodyHtml}`;
}

function mount(root) {
  $$("[data-tab]", root).forEach((b) => b.onclick = () => { tabNow = b.dataset.tab; history.replaceState(null, "", `#/ideas?tab=${tabNow}`); rerender(); });
  $$("[data-open-id]", root).forEach((b) => b.onclick = () => openIdea(b.dataset.openId));
  const rf = $("[data-refresh]", root);
  if (rf) rf.onclick = async () => { rf.disabled = true; if (!(await attempt("Asked. A fresh ideas run starts within the hour.", () => save("requests", "ideas-run", { kind: "ideas-run", status: "requested", requested_at: new Date().toISOString() })))) rf.disabled = false; };
  $$("[data-card]", root).forEach((el) => {
    const i = list("ideas").find((x) => x.id === el.dataset.card);
    if (!i) return;
    $("[data-open]", el).onclick = () => openIdea(i);
    $$("[data-v]", el).forEach((b) => b.onclick = async () => {
      b.disabled = true;
      el.style.height = el.offsetHeight + "px"; el.classList.add("leaving");
      const ok = await attempt({ make: "Picked. It joins Up next within the hour.", later: "Set aside for later.", no: "Passed." }[b.dataset.v], () => decide(i, b.dataset.v));
      if (!ok) { el.classList.remove("leaving"); el.style.height = ""; b.disabled = false; }
    });
  });
}

registerView({ id: "ideas", title: "Ideas", parent: "more", render, mount,
  lead: () => `<button class="gbtn icon" data-back aria-label="Back">${icon("chevL")}</button>`,
  mountBar: (bar) => { const b = $("[data-back]", bar); if (b) b.onclick = () => window.studioBack("#/more"); } });
