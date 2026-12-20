// Agent (#48): what the agent decided for the creator (each with an undo), what it may decide by itself (a level per kind of
// decision, with his override), what the improver changed or proposes, and whether everything is running: Studio's
// writers, the Mac's own check, the scheduled routines and anything waiting for the Mac (#51).
// Data: meta/agent (decisions, levels, proposals, routines; built from the decision log and autonomy.json by
// content-agent tools/planning/calendar/studio_feed.py), meta/agent-mac (the Mac's health check) and `macjobs`.
// Every tap here is one `requests` document (the creator's own collection): the hourly check applies it and clears it.
import { $, $$, S, list, doc, esc, icon, ago, save, attempt, registerView, registerMoreRow, rerender, openSheet, closeSheet, freshLine, openFreshness, go, isAgentsBoardEnabled } from "../app.js";

const LEVELS = [
  ["ask", "Ask me", "Asks you every time"],
  ["report", "Decide and tell me", "Decides, and tells you at 9:00 with an undo"],
  ["log", "Decide and just log it", "Decides and keeps a log here"],
];
const levelWords = (l) => (LEVELS.find((x) => x[0] === l) || LEVELS[0])[2];
const when = (at) => { const s = (Date.now() - new Date(at).getTime()) / 1000; return isNaN(s) ? "" : ago(Math.max(0, s)); };
const req = (id) => doc("requests", id);
const ask = (id, body) => save("requests", id, { ...body, status: "requested", requested_at: new Date().toISOString() });

export const JOB_WORDS = { "browser-read": "a read in your signed-in browser", "resolve-render": "a DaVinci Resolve render", "gpu-analysis": "footage analysis", "library-push": "a library upload" };
const OPEN = ["queued", "claimed", "running", "retrying"];
export const macJobs = () => list("macjobs").filter((j) => OPEN.includes(j.status) || (j.status === "failed" && !j.applied));
const jobName = (j) => String(j.runbook || j.kind || "job").replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());

/* ---------- Decided for you */
function undoBit(d) {
  const r = req("undo-" + d.id);
  if (d.undone) return `<span class="pill">Undone</span>`;
  if (r?.status === "failed") return `<span class="pill bad">Couldn't undo</span>`;
  if (r) return `<span class="pill signal">Undo asked</span>`;
  return d.can_undo === false ? "" : `<button class="btn" data-undo="${esc(d.id)}" style="flex:none">${icon("undo")}Undo</button>`;
}
function decidedRows(a) {
  const rows = (a.decided || []).slice(0, 30);
  if (!rows.length) return `<div class="group"><div class="row"><span class="main"><span class="t wrap">Nothing decided without you this week</span><span class="s wrap">Every choice was asked. Kinds of decision move up below once you let them.</span></span></div></div>`;
  return `<div class="group">${rows.map((d) => `<div class="row"><span class="main"><span class="t wrap">${esc(d.what || d.type_words || d.type)}</span><span class="s wrap">${esc([d.type_words, when(d.at)].filter(Boolean).join(" · "))}</span></span>${undoBit(d)}</div>`).join("")}</div>`;
}

/* ---------- Levels */
function levelRows(a) {
  return `<div class="group">${(a.levels || []).map((t) => {
    const r = req("autonomy-" + t.type);
    const sub = t.hard ? "Always asks you. A hard rule." : r?.status === "failed" ? `Couldn't change: ${r.error || "try again"}` : r ? `Changing to “${(LEVELS.find((x) => x[0] === r.level) || [])[1] || r.level}” at the next hourly check` : levelWords(t.level);
    const inner = `<span class="main"><span class="t wrap">${esc(t.what)}</span><span class="s wrap"${r?.status === "failed" ? ` style="color:var(--red)"` : ""}>${esc(sub)}</span></span>${t.hard ? icon("lock", "chev lockg") : icon("chevR", "chev")}`;
    return t.hard ? `<div class="row">${inner}</div>` : `<button class="row tap" data-level="${esc(t.type)}">${inner}</button>`;
  }).join("")}</div>`;
}
function openLevel(a, type) {
  const t = (a.levels || []).find((x) => x.type === type);
  if (!t) return;
  const cur = req("autonomy-" + type)?.level || t.level;
  openSheet({
    title: t.what, sub: "How much the agent decides here by itself",
    body: `<div class="stack">${LEVELS.map(([k, label, words]) => `<button class="btn wide choice${k === cur ? " on" : ""}" data-set="${k}"><b>${esc(label)}</b><span>${esc(words)}</span></button>`).join("")}</div>
      ${t.streak ? `<p class="label" style="margin:0;font-weight:400">You said yes ${t.streak} time${t.streak === 1 ? "" : "s"} in a row here.</p>` : ""}
      ${t.last_change ? `<p class="label" style="margin:0;font-weight:400">Last changed ${esc(when(t.last_change.at))}${t.last_change.why && t.last_change.why !== "sid" ? ` (${esc(t.last_change.why)})` : ""}.</p>` : ""}`,
    mount: (sh) => $$("[data-set]", sh).forEach((b) => b.onclick = async () => {
      const lv = b.dataset.set;
      if (lv === t.level && !req("autonomy-" + type)) return closeSheet();
      if (await attempt("Saved. It changes at the next hourly check.", () => ask("autonomy-" + type, { kind: "autonomy", type, level: lv, answer: LEVELS.find((x) => x[0] === lv)[1] }))) closeSheet();
    }),
  });
}

/* ---------- Proposed and changed by the improver */
function proposalRows(a) {
  const im = a.improver || {};
  const promos = (a.promotions || []).map((p) => ({ id: "promo:" + p.type, title: `Let the agent decide: ${p.what}`, sub: `You said yes ${p.streak} times in a row`, open: () => openLevel(a, p.type) }));
  const props = (im.proposals || []).map((p) => ({ id: p.id, title: p.title, sub: p.answered ? `You said ${p.answered}` : p.area_words || p.area || "", open: () => openProposal(p) }));
  const all = [...promos, ...props];
  if (!all.length) return "";
  return `<section class="section"><h2>Proposed<small class="num">${all.length}</small></h2><div class="group">${all.map((p, n) => `<button class="row tap" data-prop="${n}"><span class="main"><span class="t wrap">${esc(p.title)}</span>${p.sub ? `<span class="s wrap">${esc(p.sub)}</span>` : ""}</span>${icon("chevR", "chev")}</button>`).join("")}</div>
    <p class="note">The agent never changes its own rules, budgets or your taste. It proposes; you decide.</p></section>`;
}
function proposalList(a) {
  const im = a.improver || {};
  return [...(a.promotions || []).map((p) => ({ open: () => openLevel(a, p.type) })), ...(im.proposals || []).map((p) => ({ open: () => openProposal(p) }))];
}
export function openProposal(p) {
  const r = p.decide && req(p.decide.doc_id);
  const state = p.answered ? `You said ${p.answered}.` : r?.status === "failed" ? `Couldn't record your answer: ${r.error || "try again"}` : r ? `You said ${r.answer}. Recorded at the next hourly check.` : "";
  openSheet({
    title: p.title, sub: esc(p.area_words || p.area || ""),
    body: `${p.why ? `<p class="cap open">${esc(p.why)}</p>` : ""}
      ${(p.evidence || []).length ? `<div class="stack"><span class="label">What it's based on</span><div class="group">${p.evidence.map((e) => `<div class="row"><span class="main"><span class="t wrap">${esc(e)}</span></span></div>`).join("")}</div></div>` : ""}
      ${p.class_why ? `<p class="label" style="margin:0;font-weight:400">Why it asks: ${esc(p.class_why)}.</p>` : ""}
      ${state ? `<div class="group"><div class="row"><span class="main"><span class="t wrap">${esc(state)}</span></span></div></div>` : ""}
      ${p.decide && !p.answered && (!r || r.status === "failed") ? `<div class="stack">${p.decide.options.map((o, n) => `<button class="btn wide${n === 0 ? " primary" : ""}" data-say="${n}">${esc(o.label)}</button>`).join("")}</div>` : isAgentsBoardEnabled() && !p.decide && !p.answered ? `<form class="stack" id="propNote"><textarea class="field" name="note" rows="3" placeholder="Tell an agent what to do (e.g. keep the budget as-is, or raise it to X)." aria-label="Your answer"></textarea><button class="btn primary wide">Send to an agent</button></form>` : ""}`,
    mount: (sh) => {
      $$("[data-say]", sh).forEach((b) => b.onclick = async () => {
        const o = p.decide.options[+b.dataset.say];
        if (await attempt("Saved. Recorded at the next hourly check.", () => ask(p.decide.doc_id, { ...p.decide.body, verdict: o.value, answer: o.label }))) closeSheet();
      });
      const form = $("#propNote", sh);
      if (form) form.onsubmit = async (e) => {
        e.preventDefault();
        const note = form.elements.note.value.trim();
        if (!note) return;
        const btn = $("button", form); btn.disabled = true;
        const text = `Proposal: ${p.title}\nSid's answer from Studio: ${note}\nProposal id: ${p.id}. Handle or dismiss this proposal accordingly.`;
        if (await attempt("Sent to the board. Antigravity starts on it within about ten minutes.", () => ask(`board-task-${Date.now()}`, { kind: "board-task", text, for: null, title: `Proposal: ${p.title}` }))) closeSheet();
        else btn.disabled = false;
      };
    },
  });
}
function changedRows(a) {
  const ch = (a.improver || {}).applied || [];
  if (!ch.length) return "";
  return `<section class="section"><h2>Changed by itself<small>last 7 nights</small></h2><div class="group">${ch.map((c) => `<div class="row"><span class="main"><span class="t wrap">${esc(c.title)}</span><span class="s wrap">${esc([c.area_words || c.area, c.night].filter(Boolean).join(" · "))}</span></span>${c.decision_id ? undoBit({ id: c.decision_id, undone: c.undone }) : ""}</div>`).join("")}</div></section>`;
}

/* ---------- Health */
function healthRows(a) {
  const mac = doc("meta", "agent-mac");
  const writers = S.fresh?.writers || [];
  const silent = writers.filter((w) => w.silent);
  const jobs = macJobs();
  const rows = [];
  rows.push(`<button class="row tap" data-fresh-open><span class="main"><span class="t">Studio's data</span><span class="s wrap">${writers.length ? (silent.length ? `${silent.map((w) => w.writer).join(", ")} stopped sending` : writers.length === 1 ? "Its writer is sending on time" : `All ${writers.length} writers are sending on time`) : "Nothing has come in yet"}</span></span><i class="dot" style="background:${silent.length ? "var(--red)" : "var(--green)"}"></i></button>`);
  if (mac) {
    const red = mac.red || [];
    rows.push(`<button class="row tap" data-mac><span class="main"><span class="t">The Mac</span><span class="s wrap">${red.length ? `${red.length} thing${red.length === 1 ? "" : "s"} to look at` : "Its routines and records are in step"}${mac.as_of ? ` · checked ${esc(when(mac.as_of))}` : ""}</span></span><i class="dot" style="background:${red.length ? "var(--yellow)" : "var(--green)"}"></i></button>`);
  }
  rows.push(`<button class="row tap" data-jobs><span class="main"><span class="t">Waiting for the Mac</span><span class="s wrap">${jobs.length ? jobs.map(jobName).slice(0, 3).join(", ") : "Nothing. The Mac picks jobs up hourly while it's awake."}</span></span>${jobs.length ? `<span class="v">${jobs.length}</span>` : `<i class="dot" style="background:var(--green)"></i>`}</button>`);
  const routines = a.routines || [];
  if (routines.length) rows.push(`<button class="row tap" data-routines><span class="main"><span class="t">Scheduled routines</span><span class="s wrap">${routines.filter((r) => r.runs_on === "cloud").length} in the cloud, ${routines.filter((r) => r.runs_on !== "cloud").length} on the Mac</span></span>${icon("chevR", "chev")}</button>`);
  return `<div class="group">${rows.join("")}</div>`;
}
function openMac() {
  const mac = doc("meta", "agent-mac") || {};
  const runs = Object.entries(mac.runs_7d || {});
  openSheet({
    title: "The Mac", sub: mac.as_of ? `Checked ${esc(when(mac.as_of))}` : "",
    body: `${(mac.red || []).length ? `<div class="stack"><span class="label">To look at</span><div class="group">${mac.red.map((r) => `<div class="row"><span class="main"><span class="t wrap">${esc(r)}</span></span></div>`).join("")}</div></div>` : `<div class="group"><div class="row"><span class="main"><span class="t">Everything is in step</span></span></div></div>`}
      ${runs.length ? `<div class="stack"><span class="label">Runs on the Mac, last 7 days</span><div class="group">${runs.map(([id, r]) => `<div class="row"><span class="main"><span class="t">${esc(id.replace(/-/g, " "))}</span><span class="s">${r.unfinished ? `${r.unfinished} didn't finish · ` : ""}last ${esc(when(r.last))}</span></span><span class="v">${r.done}</span></div>`).join("")}</div></div>` : ""}
      ${(mac.connections?.needs_attention || []).length ? `<div class="stack"><span class="label">Connections to check</span><div class="group">${mac.connections.needs_attention.map((c) => `<div class="row"><span class="main"><span class="t wrap">${esc(c)}</span></span></div>`).join("")}</div></div>` : ""}`,
  });
}
export function openJobs() {
  const jobs = macJobs();
  openSheet({
    title: "Waiting for the Mac", sub: "Work only your Mac can do: its signed-in browser, DaVinci Resolve, the libraries",
    body: jobs.length ? `<div class="group">${jobs.map((j) => {
      const st = j.status === "failed" ? "Failed after 3 tries" : j.status === "queued" ? `Queued ${when(j.created_by?.at)}` : j.status === "retrying" ? `Trying again (attempt ${j.attempt + 1} of ${j.max_attempts || 3})` : "The Mac is on it";
      return `<div class="row"><span class="main"><span class="t wrap">${esc(jobName(j))}</span><span class="s wrap">${esc([JOB_WORDS[j.kind], j.project, st].filter(Boolean).join(" · "))}${j.error?.message ? ` · ${esc(j.error.message)}` : ""}</span></span><span class="pill${j.status === "failed" ? " bad" : ""}">${j.status === "failed" ? "Failed" : j.status === "queued" ? "Waiting" : "Running"}</span></div>`;
    }).join("")}</div><p class="label" style="margin:0;font-weight:400">The Mac checks hourly while it's awake and tries each job up to three times.</p>`
      : `<div class="group"><div class="row"><span class="main"><span class="t">Nothing is waiting</span><span class="s wrap">The Mac checks hourly while it's awake.</span></span></div></div>`,
  });
}
function openRoutines(a) {
  const by = (where) => (a.routines || []).filter((r) => (r.runs_on === "cloud") === (where === "cloud"));
  const rows = (rs) => `<div class="group">${rs.map((r) => `<div class="row"><span class="main"><span class="t wrap">${esc(r.title)}</span><span class="s wrap">${esc(r.when || "")}</span></span>${r.enabled === false ? `<span class="pill">Off</span>` : ""}</div>`).join("")}</div>`;
  openSheet({ title: "Scheduled routines", sub: "What runs by itself", body: `<div class="stack"><span class="label">In the cloud</span>${rows(by("cloud"))}</div><div class="stack"><span class="label">On the Mac</span>${rows(by("mac"))}</div>` });
}

/* ---------- The view */
function render() {
  const a = doc("meta", "agent");
  const head = `<div class="large"><h1>Autonomy &amp; health</h1></div><div style="margin:0 0 var(--s5)">${freshLine()}</div>`;
  if (!a) return head + (S.loaded ? `<div class="empty">${icon("agent")}<h3>Nothing from the agent yet</h3><p>Its decisions, levels and health show up after the next sync.</p></div>` : `<div class="skeleton"></div>`);
  const q = a.questions;
  return `${head}
    ${q ? `<section class="section"><div class="stats"><div class="stat"><b>${esc(q.week ?? "–")}</b><span>questions asked, last 7 days</span></div><div class="stat"><b>${esc(q.last_week ?? "–")}</b><span>the 7 days before</span></div></div><p class="note">The aim is 3 or fewer for each video.</p></section>` : ""}
    <section class="section"><h2>Decided for you<small>last 7 days</small></h2>${decidedRows(a)}</section>
    ${proposalRows(a)}${changedRows(a)}
    <section class="section"><h2>What it may decide</h2>${levelRows(a)}<p class="note">Publishing, new spend, locked scripts, your likeness, deleting media and scope are always yours.</p></section>
    <section class="section"><h2>Health</h2>${healthRows(a)}</section>`;
}
function mount(root) {
  const a = doc("meta", "agent");
  if (!a) return;
  $$("[data-undo]", root).forEach((b) => b.onclick = async () => { b.disabled = true;
    if (!(await attempt("Undo asked. It's put back at the next hourly check.", () => ask("undo-" + b.dataset.undo, { kind: "undo", decision: b.dataset.undo, answer: "Undo" })))) b.disabled = false; });
  $$("[data-level]", root).forEach((b) => b.onclick = () => openLevel(a, b.dataset.level));
  const props = proposalList(a);
  $$("[data-prop]", root).forEach((b) => b.onclick = () => props[+b.dataset.prop]?.open());
  const on = (sel, fn) => { const el = $(sel, root); if (el) el.onclick = fn; };
  on("[data-fresh-open]", openFreshness); on("[data-mac]", openMac); on("[data-jobs]", openJobs); on("[data-routines]", () => openRoutines(a));
}

registerView({ id: "agent", title: "Autonomy & health", parent: "more", render, mount, lead: () => `<a class="gbtn icon" href="#/more" aria-label="Back to Menu">${icon("chevL")}</a>` });
registerMoreRow({
  id: "agent", group: "Settings", title: "Autonomy & health", icon: "agent", tint: "#5e5ce6",
  subtitle: () => { const a = doc("meta", "agent"); const n = macJobs().length; return a ? [`${(a.decided || []).filter((d) => !d.undone).length} decided for you this week`, n ? `${n} waiting for the Mac` : ""].filter(Boolean).join(" · ") : "What it may decide, undos, health"; },
  open: () => go("agent"),
});
