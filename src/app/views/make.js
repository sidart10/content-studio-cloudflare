// The board: Studio's home. Every video as a slate with its stage rail (public/studio-make.js draws it, and each
// video's page, into #mk-root on its own data, so the shell doesn't redraw it under a playing cut). What waits on
// the creator (a cut to review, a post to send, an approval, something broken) is the Inbox tab's; the board carries one
// line that says how much and leads there (2026-12-18).
import { S, $, list, docs, registerView, freshLine, isAgentsBoardEnabled } from "../app.js";
import { waitingCount } from "./inbox.js";
import { openPiece } from "./piece.js";

// Up next reads the classic page's globals S.slate and S.lanes: give it the same shapes from the shell's data.
window.S = window.S || {
  get slate() { return list("slate").map((r) => ({ ...r, idea: r.idea || r.id })); },
  get lanes() { return docs("lanes"); },
  get makeAsks() { return isAgentsBoardEnabled() ? docs("requests") : {}; },
  get boardTasks() { if (!isAgentsBoardEnabled()) return []; const b = docs("meta").board; return b ? [...(b.tasks || []), ...(b.done || [])] : []; },
  get pieces() { return list("pieces"); }, // a video's Release stage lists its posts
};
window.studioOpenPiece = openPiece;

// The board is videos only. What waits on the creator lives in the Inbox tab; the board says how much, in one line.
function stripHtml() {
  if (!S.loaded) return "";
  const n = waitingCount();
  return n ? `<a class="wait-link" href="#/inbox"><i></i><span>${n} waiting on you</span><b>Inbox ›</b></a>` : "";
}
// The line is redrawn on every data refresh; the board below redraws itself.
let sig = "", askSig = null;
function refresh(root) {
  const el = $("#mk-wait", root);
  if (!el) return;
  const html = stripHtml();
  if (html !== sig) { sig = html; el.innerHTML = html; }
  // A Start making ask changes a Not started row's tag (Asked, On the board): redraw the list when one changes.
  const asks = JSON.stringify(Object.entries(docs("requests")).filter(([k]) => k.startsWith("make-")).map(([k, v]) => [k, v.status]).sort());
  if (asks !== askSig) { const first = askSig === null; askSig = asks; if (!first && window.StudioMake && !window.StudioMake._state.open) window.StudioMake.render(); }
  const f = $(".mk-viewhead [data-fresh]", root);
  if (f) f.outerHTML = freshLine();
}

function render(params) {
  sig = "";
  return `<div class="mk-viewhead"><div class="large"><h1>Board</h1></div><div style="margin:0 0 var(--s4)">${freshLine()}</div><div id="mk-wait"></div></div>
    <section id="make"><div id="mk-root">${S.loaded ? "" : `<div class="skeleton"></div>`}</div></section>`;
}
function mount(root, params) {
  refresh(root);
  const draw = () => {
    const M = window.StudioMake;
    if (!M) return setTimeout(draw, 50); // studio-make.js loads deferred
    const project = params.get("project"), tab = params.get("tab");
    if (tab) M._state.ltab = tab; // #/make?tab=moving|parked|next|done
    if (project && M._state.open !== project) M.openItem(project);
    else if (!project && M._state.open) M.closeItem(); // the board tab itself opens on the list
    else M.render();
    refresh(root); // which videos are parked is known once the module is up
  };
  draw();
}

registerView({ id: "make", title: "Board", tab: "Board", icon: "grid", render, mount, refresh, selfRendering: true });
