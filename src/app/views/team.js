// Agents: the work the creator has handed to agents, as its own tab. Rebuilt 2026-12-19 after his second note ("still very
// janky and I don't know how to use it"): the first build showed the board's raw data (state words, file paths, a wall
// of every note). Now it reads top to bottom as one question each: what needs you, what is being worked on, what is
// waiting for an agent, what got done. One button at the top hands out a task. A card says where the task stands in a
// sentence and the last thing the agent said in plain words; tapping it shows each step, the video it made (with a
// button to open it) and, while it is open, a way to cancel it.
// Data: meta/board, written on the Mac from the Vercel Board (content-agent tools/planning/calendar/make_requests.py
// `board`). A task's steps are the replies its agent left on the task's thread (content-board skill, "Log your steps").
// His taps are `requests` documents the same run applies:
//   board-done-<task>     {kind: board-done, task}        -> the task is completed on the board
//   board-cancel-<task>   {kind: board-cancel, task}      -> the task is cancelled on the board
//   board-task-<time>     {kind: board-task, text, for}   -> a task is handed out on the board
import { $, $$, list, doc, esc, icon, ago, save, attempt, registerView, rerender, openSheet, closeSheet, freshLine, isAgentsBoardEnabled } from "../app.js";

const KNOWN = ["claude", "codex", "antigravity", "grok", "muse"];   // the agents he can hand a task to by name
const AUTO = ["antigravity"];   // the agents the Mac's pickup job starts by itself (content-agent task_pickup.py)
const DONE_SHOWN = 5;
const board = () => doc("meta", "board");
const when = (at) => { const s = (Date.now() - new Date(at).getTime()) / 1000; return isNaN(s) ? "" : ago(Math.max(0, s)); };
const name = (w) => !w ? "" : w === "you" || w === "sid" ? "You" : w === "tracker" ? "Studio" : w.charAt(0).toUpperCase() + w.slice(1);
const asks = (kind) => list("requests").filter((r) => r.kind === kind && r.status !== "failed");
const doneAsked = (id) => asks("board-done").some((r) => r.task === id);
const cancelAsked = (id) => asks("board-cancel").some((r) => r.task === id);
const notesOf = (t) => (t.steps || []).filter((s) => s.what === "note");
const isTest = (t) => /^(TEST, ignore|Board self-test|Pickup check)/i.test(t.text || "");
const seen = (rows) => (rows || []).filter((t) => !isTest(t));
const all = (b) => [...seen(b.for_sid), ...seen(b.tasks), ...seen(b.done)];
const closed = (t) => ["completed", "failed", "canceled"].includes(t.state);
/** The task's name as he'd say it: the first line, without the "Start making:" the board carries. */
const title = (t) => String(t.text || "").split("\n")[0].replace(/^Start making:\s*/i, "");
const brief = (t) => String(t.text || "").split("\n").slice(1).join("\n").trim();
/** The video a task made or is about: by its idea, or by the project an agent named in a note. */
function videoOf(t) {
  const made = list("make");
  if (t.labels?.idea) { const p = made.find((x) => x.idea === t.labels.idea); if (p) return p; }
  const said = [t.result, ...(t.steps || []).map((s) => s.text)].join(" ").match(/\b(?:VID|PROJ)-\d{4}-\d{2}-[a-z0-9-]+/);
  return said ? made.find((x) => x.id === said[0]) || null : null;
}
/** What a video waits on him for, if anything (its first line). */
const yours = (v) => (Array.isArray(v.waits_on) ? v.waits_on[0] : "") || "";
/** An agent's note as a sentence for him: no "Step:" label, no folder paths, no ids. */
function plain(text) {
  const projectName = (id) => { const p = list("make").find((x) => x.id === id); return p ? `"${p.title}"` : "the video's folder"; };
  return String(text || "").replace(/^(Started|Step|Done):\s*/i, "")
    .replace(/\(idea [a-z0-9-]+\)\s*/gi, "")
    .replace(/\s*\((?:[\w-]+\.(?:md|json|yaml|jsonl)(?:,\s*|\s+and\s+)?)+\)/gi, "")
    .replace(/(?:workspace\/)?[\w.-]+(?:\/[\w.-]+)+/g, (path) => { const dot = /\.$/.test(path) ? "." : "", last = path.replace(/[./]+$/, "").split("/").pop(); return (/^(VID|PROJ)-\d{4}/.test(last) ? projectName(last) : last) + dot; })
    .replace(/\b(?:VID|PROJ)-\d{4}-\d{2}-[a-z0-9-]+/g, projectName)
    .replace(/\s{2,}/g, " ").trim();
}
/** How many things here need the creator: what only he can do, and tasks an agent stopped on for him. */
export const teamCount = () => { if (!isAgentsBoardEnabled()) return 0; const b = board(); return b ? seen(b.for_sid).filter((t) => !doneAsked(t.id)).length + seen(b.tasks).filter((t) => t.state === "blocked").length : 0; };
/** The board task for one of his Start making asks, if the board has it (the Not started row says who has it). */
export const taskForIdea = (idea) => { if (!isAgentsBoardEnabled()) return null; const b = board(); return b ? [...(b.tasks || []), ...(b.done || [])].find((t) => t.labels?.idea === idea) || null : null; };

let only = "";        // the agent whose tasks are shown; "" is everyone
let allDone = false;  // the Done list shows every finished task, not just the latest few

/** Where a task stands, as a sentence, and its colour. */
function standing(t, mine) {
  if (cancelAsked(t.id) && !closed(t)) return ["Cancelling", ""];
  if (mine) return doneAsked(t.id) ? ["You marked this done", "good"] : ["Waiting on you", "signal"];
  if (t.state === "blocked") return [`${name(t.holder || t.did) || "The agent"} is stuck and needs you`, "bad"];
  if (t.state === "claimed") return [`${name(t.holder) || "An agent"} is working on it`, "signal"];
  if (t.state === "completed") return [t.did ? `Done by ${name(t.did)}` : "Done", "good"];
  if (t.state === "failed") return [t.did ? `${name(t.did)} could not finish it` : "Not finished", "bad"];
  if (t.state === "canceled") return ["Cancelled", ""];
  if (t.state === "waiting") return ["Waiting for another task to finish first", ""];
  return [t.for ? `Waiting for ${name(t.for)} to pick it up` : "Waiting for an agent to pick it up", ""];
}
/** The line under a card's title: the last thing said about it, in plain words. */
function lastWord(t) {
  const notes = notesOf(t), last = notes[notes.length - 1];
  if (closed(t) && t.result) return plain(t.result);
  if (last) return plain(last.text);
  return t.result ? plain(t.result) : "";
}
/** Work he asked for in a chat, logged by the agent afterwards (content-agent tools/workspace/board_log.py). */
const fromChat = (t) => (t.labels || {}).kind === "chat";
function card(t, mine) {
  const [word0, tone] = standing(t, mine), word = fromChat(t) ? `${word0} · from a chat` : word0, said = lastWord(t), v = closed(t) ? videoOf(t) : null;
  const turn = v && yours(v) ? `Your turn: ${plain(yours(v))}` : "";
  return `<button class="task" data-task="${esc(t.id)}">
    <span class="task-state ${tone}"><i aria-hidden="true"></i><span>${esc(word)}</span><span class="task-when">${esc(when(t.last_at || t.at))}</span></span>
    <span class="task-t">${esc(title(t))}</span>
    ${said ? `<span class="task-last">${esc(said)}</span>` : ""}
    ${turn ? `<span class="task-turn">${esc(turn)}</span>` : ""}</button>`;
}
/** A task opened: the video it made, each step and who took it, what was asked, and what he can do about it. */
function trail(t, mine) {
  const line = (s) => {
    if (s.what === "asked") return ["", s.who === "you" ? (fromChat(t) ? "You asked for this in a chat" : "You asked for this") : `${name(s.who)} handed this out`, null];
    if (s.what === "working") return ["now", `${name(s.who)} is working on it now`, null];
    if (s.what === "stuck") return ["bad", `${name(s.who)} is stuck and needs you`, s.text];
    if (s.what === "done") return ["good", s.who ? `${name(s.who)} finished it` : "Finished", s.text];
    if (s.what === "gave up") return ["bad", s.who ? `${name(s.who)} could not finish it` : "Not finished", s.text];
    if (s.what === "canceled") return ["", "Cancelled", s.text];
    const start = /^Started:/i.test(s.text || ""), end = /^Done:/i.test(s.text || "");
    return [end ? "good" : "", `${name(s.who)}${start ? " started" : end ? " wrapped up" : ""}`, s.text];
  };
  const steps = (t.steps || [{ who: t.by, at: t.at, what: "asked" }]).map((s) => { const [tone, head, text] = line(s); return `<li class="${tone}"><span class="step-h"><b>${esc(head)}</b>${s.at ? `<span>${esc(when(s.at))}</span>` : ""}</span>${text ? `<span class="step-t">${esc(plain(text))}</span>` : ""}</li>`; }).join("");
  const quiet = !closed(t) && !mine && !notesOf(t).length ? `<p class="step-none">${t.state === "claimed" ? `${esc(name(t.holder) || "The agent")} has taken this and has not said anything yet.` : !t.for || AUTO.includes(t.for) ? "No agent has taken this yet. Antigravity starts on waiting tasks by itself, usually within ten minutes." : `This waits for ${esc(name(t.for))}, which takes it the next time you start a session with it. Only Antigravity starts by itself.`}</p>` : "";
  const v = videoOf(t);
  const video = v ? `<div class="task-video"><span class="label">The video</span><b>${esc(v.title)}</b>${yours(v) ? `<span class="task-turn">Your turn: ${esc(plain(yours(v)))}</span>` : v.next ? `<span>Next: ${esc(plain(v.next))}</span>` : ""}
    <button class="btn primary wide" data-open="${esc(v.id)}">Open the video</button></div>` : "";
  const acts = mine && !doneAsked(t.id) ? `<button class="btn primary wide" data-done="${esc(t.id)}">I've done this</button>`
    : !mine && !closed(t) && !cancelAsked(t.id) ? `<button class="btn danger wide" data-cancel="${esc(t.id)}">Cancel this task</button>` : "";
  return `${video}<h3 class="label" style="margin:${v ? "var(--s5)" : "0"} 0 var(--s2)">What happened</h3><ol class="steps">${steps}</ol>${quiet}
    ${brief(t) ? `<details class="task-brief"><summary>What the agent was told</summary><p class="brief">${esc(brief(t))}</p></details>` : ""}
    ${acts ? `<div style="margin-top:var(--s5)">${acts}</div>` : ""}`;
}
function openTask(id) {
  const find = () => { const b = board(); return b ? all(b).find((t) => t.id === id) : null; };
  const isMine = () => seen(board()?.for_sid).some((t) => t.id === id);
  const t = find();
  if (!t) return;
  const ask = (kind, said) => save("requests", `${kind}-${id}`, { kind, task: id, title: title(t), status: "requested", requested_at: new Date().toISOString() }).then(() => said);
  const wire = (sh) => {
    $$("[data-open]", sh).forEach((b) => b.onclick = () => { closeSheet(); location.hash = `#/make?project=${encodeURIComponent(b.dataset.open)}`; });
    $$("[data-done]", sh).forEach((b) => b.onclick = async () => { b.disabled = true; if (!(await attempt("Marked done.", () => ask("board-done")))) b.disabled = false; });
    $$("[data-cancel]", sh).forEach((b) => b.onclick = async () => {
      if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Tap again to cancel it"; return; }
      b.disabled = true;
      if (await attempt("Cancelled. Agents stop seeing it within minutes.", () => ask("board-cancel"))) closeSheet(); else b.disabled = false;
    });
  };
  openSheet({ title: title(t), sub: esc(standing(t, isMine())[0]), body: trail(t, isMine()), mount: wire,
    refresh: (sh) => { const now = find(); if (now && !$("[data-sure]", sh)) { $(".scroll", sh).innerHTML = trail(now, isMine()); wire(sh); } } });
}
/** Hand out a task: what to do, and who should do it. */
function openNew(agents) {
  const who = ["", ...new Set([...KNOWN, ...agents])];
  const body = `<form class="stack" id="teamAdd">
    <textarea class="field" name="text" rows="5" placeholder="What should be done? Say which video it is for and how to tell it's finished." aria-label="The task" required></textarea>
    <div><span class="label" style="display:block;margin:0 0 var(--s2)">Who should do it</span>
      <div class="pick" role="radiogroup" aria-label="Who should do it">${who.map((w, i) => `<label><input type="radio" name="for" value="${esc(w)}"${i ? "" : " checked"}><span>${esc(w ? name(w) : "Any agent")}</span></label>`).join("")}</div></div>
    <button class="btn primary wide">Hand it out</button>
    <p class="step-none">Any agent or Antigravity: it starts by itself within about ten minutes. The others take it the next time you start a session with them. Publishing and paid generation still need your OK.</p></form>`;
  openSheet({ title: "Give an agent a task", body, mount: (sh) => {
    const form = $("#teamAdd", sh);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const text = form.elements.text.value.trim(), to = form.elements.for.value;
      if (!text) return;
      const btn = $("button.btn", form); btn.disabled = true;
      if (await attempt("Handed out. It reaches the board within minutes.", () => save("requests", `board-task-${Date.now()}`, { kind: "board-task", text, for: to || null, title: text.split("\n")[0], status: "requested", requested_at: new Date().toISOString() }))) closeSheet(); else btn.disabled = false;
    };
    form.elements.text.focus();
  } });
}

function render() {
  if (!isAgentsBoardEnabled()) return "";
  const b = board();
  if (!b) return `<div class="large"><h1>Agents</h1></div><div class="empty">${icon("agent")}<p>The content board hasn't been read yet. The Mac sends it every few minutes.</p></div>`;
  const tasks = seen(b.tasks), finished = seen(b.done), handed = asks("board-task");
  // Every agent he works with has a button, even with nothing done yet, so a missing one stands out (2026-12-20).
  const agents = [...new Set([...KNOWN, ...tasks.map((t) => t.holder), ...finished.map((t) => t.did), ...tasks.concat(finished).flatMap((t) => notesOf(t).map((s) => s.who))].filter((w) => w && w !== "you" && w !== "tracker"))];
  if (only && !agents.includes(only)) only = "";
  const touched = (t) => !only || t.holder === only || t.did === only || t.for === only || (t.steps || []).some((s) => s.who === only);
  const mine = only ? [] : seen(b.for_sid).filter((t) => !doneAsked(t.id)), stuck = tasks.filter((t) => t.state === "blocked" && touched(t));
  const going = tasks.filter((t) => t.state === "claimed" && touched(t)), open = tasks.filter((t) => !["claimed", "blocked"].includes(t.state) && touched(t));
  const done = finished.filter(touched), shown = allDone ? done : done.slice(0, DONE_SHOWN);
  const sec = (head, n, inner, hint = "") => `<section class="tasks"><h2 class="tasks-h"><span>${esc(head)}</span><span class="num">${n}</span></h2>${hint ? `<p class="task-none">${esc(hint)}</p>` : ""}${inner}</section>`;
  const queued = only ? "" : handed.map((r) => `<div class="task queued"><span class="task-state"><i aria-hidden="true"></i><span>Sending to the board</span></span><span class="task-t">${esc(String(r.text || "").split("\n")[0])}</span><span class="task-last">${esc(r.for ? `For ${name(r.for)}` : "For any agent")}</span></div>`).join("");
  const count = (w) => { const on = tasks.filter((t) => t.holder === w).length, did = finished.filter((t) => t.did === w).length; return [on ? `${on} now` : "", `${did} done`].filter(Boolean).join(", "); };
  const nothing = !mine.length && !stuck.length && !going.length && !open.length && !handed.length && !done.length;
  return `<div class="large"><h1>Agents</h1></div>
    <p class="tasks-lede">Work you've handed to agents, and what they did when you asked in a chat. Tap one to see each step.</p>
    <button class="btn primary wide" id="teamNew" style="margin:0 0 var(--s5)">Give an agent a task</button>
    ${agents.length > 1 ? `<div class="who" role="group" aria-label="Show one agent's tasks"><button class="${only ? "" : "on"}" data-who="">Everyone</button>${agents.map((a) => `<button class="${only === a ? "on" : ""}" data-who="${esc(a)}">${esc(name(a))} <span>${esc(count(a))}</span></button>`).join("")}</div>` : ""}
    ${nothing ? `<p class="task-none">${only ? `${esc(name(only))} has no tasks.` : "No tasks yet. Hand one out above, or tap Start making on an idea in the Board."}</p>` : ""}
    ${mine.length + stuck.length ? sec("Needs you", mine.length + stuck.length, stuck.map((t) => card(t)).join("") + mine.map((t) => card(t, true)).join("")) : ""}
    ${going.length ? sec("Being worked on", going.length, going.map((t) => card(t)).join("")) : ""}
    ${open.length + (only ? 0 : handed.length) ? sec("Waiting for an agent", open.length + (only ? 0 : handed.length), queued + open.map((t) => card(t)).join("")) : ""}
    ${done.length ? sec("Done", done.length, shown.map((t) => card(t)).join("") + (done.length > shown.length ? `<button class="btn plain" id="teamMore">Show all ${done.length}</button>` : "")) : ""}
    <div style="margin:0 0 var(--s4)">${freshLine()}</div>`;
}

function mount(root) {
  $$("[data-task]", root).forEach((b) => b.onclick = () => openTask(b.dataset.task));
  $$("[data-who]", root).forEach((b) => b.onclick = () => { only = b.dataset.who; rerender(); });
  const more = $("#teamMore", root); if (more) more.onclick = () => { allDone = true; rerender(); };
  const add = $("#teamNew", root);
  if (add) add.onclick = () => openNew($$("[data-who]", root).map((b) => b.dataset.who).filter(Boolean));
}

window.studioTaskForIdea = taskForIdea;

registerView({ id: "team", title: "Agents", tab: "Agents", icon: "agent", render, mount, badge: () => teamCount() });
