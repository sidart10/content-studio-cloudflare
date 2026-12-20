// Studio's Make tab (#43): everything being made, with its stage and what it waits on, "Up next" on top in the creator's
// order; each item's page with its stage rail, the cut review as a filmstrip of beats, the script page with its
// read-along, covers, captions and platforms. It replaces the Video Editor artifact.
//
// Dark filmstrip and stage-rail layout for the Make tab, scoped to #make.
//
// Data, all through the db shim (studio-db.js):
//   make/<project>   the Mac's sync: stage from the manifest, waits-on and next from the progress tool
//   stages/<project> the research brief, sources and storyboard, with stills from a cut when available
//   cuts/<cut>       one per cut version (the Video Editor's document: beats, words, checks, rounds, notes)
//   cutnotes/<id>    the creator's sent notes (an owner collection). The Mac files them in the project's notes ledger,
//                    re-renders only the noted beats, clears the document and puts the new cut up here.
//   slate, lanes     Up next: picked ideas, by the creator's lane (Next, Soon, not sorted, Backlog) then priority
// Media plays from /make-media/ (private R2 behind Access, owner only, byte ranges for iPhone video).
//
// The shell needs only: a nav button data-t="make", <section id="make">, "make" in TABS, and a call to
// window.StudioMake.render() in renderAll (it renders on its own data as well). Every style below is scoped to
// #make and carries its own tokens, so the module looks the same in the new shell and on the classic page.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const mmss = (t) => { t = Math.max(0, Number(t) || 0); const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s < 10 ? "0" : ""}${s.toFixed(1)}` };
  const keep = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v) } catch (e) {} return null };
  const toast = (t) => { const el = $("status"); if (el) el.textContent = t };

  const STAGES = [["research", "Research"], ["script", "Script"], ["visuals", "Visuals"], ["edit", "Edit"], ["packaging", "Package"], ["publish", "Ready to post"]];
  const KIND = { video: "Long video", short: "Short", post: "Post" };
  const ROUTE = { video: "Long video", short: "Short", post: "Post" };
  const LANE = { next: 0, soon: 1, backlog: 3 };
  // the creator's "Start making" ask on a pick (requests/make-<idea>): asked, then on the content board, until a project carries it
  const asked = (r) => { let q = null; try { q = (S.makeAsks || {})["make-" + r.idea] } catch (e) {} return !q ? "" : q.status === "failed" ? "Didn't send" : q.status === "started" ? (held(r) ? "Being made" : "On the board") : "Asked" };
  const held = (r) => { try { return (S.boardTasks || []).some((t) => (t.labels || {}).idea === r.idea && t.state === "claimed") } catch (e) { return false } };
  const LANE_LABEL = { next: "Next", soon: "Soon", backlog: "Backlog" };
  const PLAT = { youtube: "YouTube", "youtube-shorts": "Shorts", instagram: "Instagram", tiktok: "TikTok", x: "X", linkedin: "LinkedIn", threads: "Threads" };
  const PCOL = { youtube: "#ff5a4f", "youtube-shorts": "#ff8078", instagram: "#e1306c", tiktok: "#25c9c4", x: "#a0a0a9", linkedin: "#3d8bfd", threads: "#a0a0a9" };

  const M = { db: null, make: [], stages: {}, cuts: {}, sent: [], loaded: false, open: keep("studio.make.open") || null, cut: {}, itab: {}, sel: {}, box: null, rise: true, ltab: keep("studio.make.tab") || null, drafts: loadDrafts() };

  // ---------- styles: the Backlot look, tokens and all, scoped to #make
  const css = `
#make {
  --mk-bg: #0a0a0c; --mk-1: #101013; --mk-2: #16161a; --mk-3: #1c1c21; --mk-line: #232329; --mk-line-2: #34343c;
  --mk-ink: #ececef; --mk-quiet: #a0a0a9; --mk-dim: #5f5f68;
  --mk-amber: #f0a83c; --mk-amber-soft: rgba(240, 168, 60, .13); --mk-on-amber: #1a1206;
  --mk-green: #4fc283; --mk-red: #e5544b;
  --mk-paper: #f2e9d5; --mk-paper-2: #e5d9be; --mk-paper-ink: #29231a; --mk-paper-quiet: #6b5f4a; --mk-mark: rgba(240, 168, 60, .42);
  --mk-film: #060607; --mk-hole: #1f1f25;
  --mk-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  --mk-type: "Courier Prime", "Courier New", Courier, ui-monospace, monospace;
  --mk-body: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", system-ui, sans-serif;
  --mk-r: 6px; --mk-r-s: 3px; --mk-fh: 104px;
  --mk-grain: url("/grain.svg");
  display: block; color: var(--mk-ink); font: 400 16px/1.5 var(--mk-body); min-width: 0; max-width: 100%;
}
@media (prefers-color-scheme: light) {
  #make {
    --mk-bg: #efe7d6; --mk-1: #f7f1e4; --mk-2: #e9e0cc; --mk-3: #dfd5be; --mk-line: #d2c6aa; --mk-line-2: #b9ab8b;
    --mk-ink: #29231a; --mk-quiet: #5c5241; --mk-dim: #9a8e76;
    --mk-amber: #b4481e; --mk-amber-soft: rgba(180, 72, 30, .11); --mk-on-amber: #fff8ef;
    --mk-green: #2f7d4f; --mk-red: #b3261e;
    --mk-paper: #fbf6ea; --mk-paper-2: #f3ebd8; --mk-mark: rgba(180, 72, 30, .22);
    --mk-film: #1d1a15; --mk-hole: #efe7d6;
  }
}
@media (min-width: 900px) { #make { --mk-fh: 148px } }
#make * { overflow-wrap: anywhere; box-sizing: border-box }
#make button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; -webkit-tap-highlight-color: transparent }
#make :focus-visible { outline: 2px solid var(--mk-amber); outline-offset: 2px; border-radius: var(--mk-r-s) }

/* labels: mono, uppercase, wide-tracked, never under 13px */
#make .mk-lbl, #make .mk-h, #make .mk-s, #make .mk-kick, #make .mk-tabs button, #make .mk-btn, #make .mk-tag, #make .mk-bh, #make .mk-n, #make .mk-rail span, #make .mk-ver, #make .mk-back, #make .mk-covers figcaption {
  font: 500 13px/1.35 var(--mk-mono); letter-spacing: .08em; text-transform: uppercase;
}
#make .mk-q { color: var(--mk-quiet); font-size: 14px; line-height: 1.45 }
#make .mk-hint { margin: 0 0 12px; color: var(--mk-quiet); font-size: 15px; line-height: 1.45 }
#make .mk-empty { padding: 16px; border: 1px dashed var(--mk-line-2); border-radius: var(--mk-r); color: var(--mk-quiet); font-size: 15px }

/* tabs: a rail of mono labels, the selected one underlined in amber */
#make .mk-tabs { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; margin: 0 0 18px; border-bottom: 1px solid var(--mk-line) }
#make .mk-tabs::-webkit-scrollbar { display: none }
#make .mk-tabs button { flex: none; min-height: 44px; padding: 0 12px; color: var(--mk-quiet); white-space: nowrap; border-bottom: 2px solid transparent; margin-bottom: -1px }
#make .mk-tabs button[aria-selected="true"] { color: var(--mk-ink); border-bottom-color: var(--mk-amber) }
#make .mk-tabs .num { color: var(--mk-amber); margin-left: 4px }
#make .mk-tabs button:not([aria-selected="true"]) .num { color: var(--mk-quiet) }

/* list */
#make .mk-sec { display: grid; gap: 10px; min-width: 0; margin-bottom: 18px }
#make .mk-h { display: flex; gap: 10px; align-items: center; margin: 14px 0 2px; color: var(--mk-quiet) }
#make .mk-h::after { content: ""; flex: 1; border-top: 1px solid var(--mk-line) }
#make .mk-h .num { color: var(--mk-ink) }
#make .mk-sec > .mk-h:first-child { margin-top: 0 }
#make .mk-cards { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 330px), 1fr)) }
#make .mk-card, #make .mk-row { position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr) 8px; column-gap: 14px; align-items: center; width: 100%; text-align: left; min-height: 44px }
#make .mk-card { background: var(--mk-1); border: 1px solid var(--mk-line); border-radius: var(--mk-r); padding: 12px }
#make .mk-card.turn { border-left: 2px solid var(--mk-amber) }
#make .mk-card.bare, #make .mk-row.bare { grid-template-columns: minmax(0, 1fr) 8px }
#make .mk-group { background: var(--mk-1); border: 1px solid var(--mk-line); border-radius: var(--mk-r); overflow: hidden }
#make .mk-row { padding: 12px }
#make .mk-row + .mk-row { border-top: 1px solid var(--mk-line) }
#make .mk-row.num { grid-template-columns: 30px minmax(0, 1fr) auto }
#make .mk-card:active, #make .mk-row:active { background: var(--mk-2) }
#make .mk-n { color: var(--mk-dim); font-variant-numeric: tabular-nums }
#make .mk-chev { width: 8px; height: 14px; color: var(--mk-dim) }
#make .mk-still, #make .mk-th { display: block; aspect-ratio: 9 / 16; border-radius: var(--mk-r-s); overflow: hidden; background: var(--mk-3); outline: 1px solid var(--mk-line) }
#make .mk-still { width: 64px } #make .mk-th { width: 46px }
#make .mk-still img, #make .mk-th img { width: 100%; height: 100%; object-fit: cover; display: block }
#make .mk-b { display: grid; gap: 4px; min-width: 0; align-content: center }
#make .mk-kick { color: var(--mk-quiet) }
#make .mk-t { font: 600 15px/1.35 var(--mk-mono); letter-spacing: .03em; text-transform: uppercase; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden }
#make .mk-s { color: var(--mk-quiet) }
#make .mk-do, #make .mk-st { display: flex; gap: 8px; align-items: baseline; font-size: 15px; line-height: 1.4 }
#make .mk-do { color: var(--mk-amber); font-weight: 600 }
#make .mk-st { color: var(--mk-quiet) }
#make .mk-st.turn { color: var(--mk-amber) }
#make .mk-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--mk-dim); transform: translateY(-1px) }
#make .mk-do .mk-dot, #make .mk-st.turn .mk-dot { background: var(--mk-amber) }
#make .mk-st.mac .mk-dot { background: var(--mk-amber); animation: mk-pulse 2s ease-in-out infinite }
#make .mk-more { justify-self: center }
#make .mk-mini { display: grid; grid-template-columns: repeat(6, 1fr); gap: 3px; max-width: 168px; margin: 2px 0 }
#make .mk-mini i { height: 3px; border-radius: 2px; background: var(--mk-line-2) }
#make .mk-mini .done { background: var(--mk-green) } #make .mk-mini .now { background: var(--mk-amber) }
#make .mk-row.parked .mk-mini .done, #make .mk-row.parked .mk-mini .now { background: var(--mk-dim) }
#make .mk-row.parked .mk-t { color: var(--mk-quiet) }
#make .mk-asof { margin: 8px 0 0 }

/* tags and buttons */
#make .mk-tag { display: inline-flex; align-items: center; gap: 6px; min-height: 26px; padding: 0 8px; border: 1px solid var(--mk-line-2); border-radius: var(--mk-r-s); color: var(--mk-quiet); white-space: nowrap }
#make .mk-tag.accent, #make .mk-tag.strong { border-color: var(--mk-amber); color: var(--mk-amber); background: var(--mk-amber-soft) }
#make .mk-tags { display: flex; gap: 6px; flex-wrap: wrap }
#make .mk-pd { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-right: 6px; vertical-align: 1px }
#make .mk-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; min-width: 44px; padding: 0 12px; border: 1px solid var(--mk-line-2); border-radius: var(--mk-r-s); background: var(--mk-2); color: var(--mk-ink); white-space: nowrap; touch-action: manipulation }
#make .mk-btn:active { background: var(--mk-3) }
#make .mk-btn.primary { background: var(--mk-amber); border-color: var(--mk-amber); color: var(--mk-on-amber); font-weight: 700 }
#make .mk-btn.good { border-color: var(--mk-green); color: var(--mk-green) }
#make .mk-btn.rec { background: var(--mk-red); border-color: var(--mk-red); color: #fff }
#make .mk-btn[disabled] { opacity: .4; pointer-events: none }
#make .mk-btn.plain { background: none; border-color: transparent; color: var(--mk-quiet); padding: 0 12px 0 4px }

/* one video's page: slate, stage rail, status */
#make .mk-page { display: grid; gap: 18px; min-width: 0 }
#make .mk-top { display: grid; gap: 12px; min-width: 0 }
#make .mk-back { justify-self: start }
#make .mk-slate { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 14px; align-items: start; padding-bottom: 14px; border-bottom: 1px solid var(--mk-line) }
#make .mk-clap { width: 34px; height: 28px; margin-top: 2px; border: 1.5px solid var(--mk-ink); border-radius: 2px; background: repeating-linear-gradient(-55deg, var(--mk-ink) 0 5px, transparent 5px 10px) top / 100% 9px no-repeat }
#make .mk-slate h2 { margin: 0; font: 700 20px/1.25 var(--mk-mono); letter-spacing: .04em; text-transform: uppercase }
#make .mk-rail { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; margin: 0 }
#make .mk-rail::-webkit-scrollbar { display: none }
#make .mk-rail button { flex: 1 0 auto; min-width: 104px; min-height: 48px; display: grid; gap: 8px; align-content: start; padding: 0 2px 8px; text-align: left }
#make .mk-rail i { display: block; height: 3px; border-radius: 2px; background: var(--mk-line-2); position: relative; overflow: hidden }
#make .mk-rail .done i { background: var(--mk-green) }
#make .mk-rail .now i { background: var(--mk-amber) }
#make .mk-rail .now i::after { content: ""; position: absolute; inset: 0; background: linear-gradient(90deg, transparent, rgba(255, 255, 255, .75), transparent); transform: translateX(-100%); animation: mk-travel 2.6s ease-in-out infinite }
#make .mk-rail span { color: var(--mk-dim); white-space: nowrap }
#make .mk-rail .done span { color: var(--mk-quiet) } #make .mk-rail .now span { color: var(--mk-amber) }
#make .mk-rail button[aria-selected="true"] span { color: var(--mk-ink); box-shadow: 0 6px 0 -4px var(--mk-ink) }
#make .mk-st.live { color: var(--mk-green) } #make .mk-st.live .mk-dot { background: var(--mk-green) }
#make .mk-status { display: grid; gap: 4px; padding: 12px 14px; background: var(--mk-1); border: 1px solid var(--mk-line); border-left: 2px solid var(--mk-line-2); border-radius: var(--mk-r); font-size: 16px; line-height: 1.45 }
#make .mk-status.turn { border-left-color: var(--mk-amber) } #make .mk-status.turn .mk-lbl { color: var(--mk-amber) }
#make .mk-status.done { border-left-color: var(--mk-green) } #make .mk-status.done .mk-lbl { color: var(--mk-green) }
#make .mk-status .mk-lbl { color: var(--mk-quiet) }
#make .mk-gate { display: grid; gap: 10px; margin-top: 8px; padding-top: 10px; border-top: 1px solid var(--mk-line) }
#make .mk-gate > .mk-btn { justify-self: start }
#make .mk-actions { display: flex; flex-wrap: wrap; gap: 8px }
#make .mk-change { display: grid; gap: 8px }
#make .mk-change[hidden] { display: none }
#make .mk-change textarea { width: 100%; min-height: 84px; padding: 10px 12px; font: 400 16px/1.45 var(--mk-body); color: var(--mk-ink); background: var(--mk-2); border: 1px solid var(--mk-line-2); border-radius: var(--mk-r-s); resize: vertical }
#make .mk-change .mk-btn { justify-self: start }
#make .mk-list { margin: 4px 0 0; padding-left: 18px; color: var(--mk-quiet); font-size: 15px }

/* the cut: player, filmstrip, the selected beat */
#make .mk-ver { display: flex; gap: 10px; align-items: center; justify-content: space-between; color: var(--mk-quiet) }
#make select { min-height: 44px; background: var(--mk-2); color: var(--mk-ink); border: 1px solid var(--mk-line-2); border-radius: var(--mk-r-s); padding: 0 10px; font: 500 14px var(--mk-mono); max-width: 70% }
#make .mk-cut { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; min-width: 0 }
#make .mk-player { position: sticky; top: var(--mk-top, 0px); z-index: 4; display: grid; gap: 6px; justify-items: center; background: var(--mk-bg); padding-bottom: 6px }
#make video { display: block; width: auto; max-width: 100%; max-height: 38vh; aspect-ratio: 9 / 16; background: #000; border-radius: var(--mk-r); outline: 1px solid var(--mk-line) }
#make .mk-work { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; min-width: 0 }
/* On a phone the cut is one screen: the video, then Play / Speak / Good / Note right under it, then the beat's words,
   then the strip. The "your turn" box is dropped here (the cut is the turn), and the send bar shows only once there
   is a note to send, so it never sits over the player's own scrubber. */
@media (max-width: 899px) {
  #make:has(.mk-cut) .mk-status { display: none }
  #make video { max-height: 32vh }
  #make .mk-work > #mkBeat { order: -1 }
  #make .mk-beat > .mk-acts { order: -1 }
  #make .mk-beat > .mk-notebox { order: -1; border-top: 0; padding-top: 0 }
  #make .mk-acts .mk-btn { flex: 1 1 0; padding-left: 4px; padding-right: 4px }
}
#make .mk-sendwrap:has(#mkSend[disabled]) { display: none }
#make .mk-cutgate { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; background: var(--mk-1); border: 1px solid var(--mk-line); border-left: 2px solid var(--mk-amber); border-radius: var(--mk-r-s) }
#make .mk-cutgate.done { border-left-color: var(--mk-green) }
#make .mk-cutgate.done .mk-lbl { color: var(--mk-green) }
#make .mk-cutgate > span { display: grid; gap: 2px; min-width: 0; flex: 1 1 180px }
#make .mk-sent { display: block; padding: 8px 12px; background: var(--mk-1); border: 1px solid var(--mk-line); border-left: 2px solid var(--mk-amber); border-radius: var(--mk-r-s); font-size: 15px; line-height: 1.4; color: var(--mk-quiet) }
#make .mk-sent:empty { display: none }
#make .mk-sent b { color: var(--mk-ink); font-weight: 600; margin-right: 8px }
#make .mk-sent > .mk-dot { display: inline-block; margin-right: 8px; transform: translateY(-2px) }
#make .mk-sent .mk-dot { background: var(--mk-amber); animation: mk-pulse 2s ease-in-out infinite }
#make .mk-sent.done { border-left-color: var(--mk-green) } #make .mk-sent.done .mk-dot { background: var(--mk-green); animation: none }
#make .mk-sent button { color: var(--mk-amber); text-decoration: underline; min-height: 32px }
@media (min-width: 900px) {
  #make .mk-cut { grid-template-columns: 300px minmax(0, 1fr); gap: 24px; align-items: start }
  #make .mk-player { top: calc(var(--mk-top, 0px) + 12px) }
  #make video { width: 100%; max-height: none }
}
#make .mk-film { position: relative; background: var(--mk-film); border-radius: var(--mk-r-s); padding: 16px 0; min-width: 0;
  background-image: var(--mk-grain), radial-gradient(circle, var(--mk-hole) 0 3px, transparent 3.6px), radial-gradient(circle, var(--mk-hole) 0 3px, transparent 3.6px);
  background-size: 160px 160px, 18px 16px, 18px 16px; background-position: 0 0, 4px 0, 4px 100%; background-repeat: repeat, repeat-x, repeat-x; background-blend-mode: soft-light, normal, normal }
#make .mk-strip { display: flex; gap: 3px; overflow-x: auto; padding: 0 10px; scrollbar-width: none; scroll-padding: 0 24px; -webkit-overflow-scrolling: touch }
#make .mk-strip::-webkit-scrollbar { display: none }
#make .mk-shot { flex: none; display: grid; gap: 5px; padding: 6px 5px; border: 1px solid transparent; border-radius: var(--mk-r-s); text-align: left; color: #a0a0a9; background: #101013 }
#make .mk-shot.sel { border-color: var(--mk-amber); background: #1c1c21; color: #ececef }
#make .mk-sl { display: flex; justify-content: space-between; gap: 6px; font: 500 13px/1.2 var(--mk-mono); letter-spacing: .04em; white-space: nowrap; font-variant-numeric: tabular-nums }
#make .mk-shot.on .mk-sl b { color: var(--mk-amber) }
#make .mk-sl b { font-weight: 600 }
#make .mk-frames { position: relative; display: flex; gap: 2px }
#make .mk-fr { display: block; height: var(--mk-fh); aspect-ratio: 9 / 16; border-radius: 2px; overflow: hidden; background: repeating-linear-gradient(135deg, #16161a 0 6px, #1c1c21 6px 12px) }
#make .mk-fr img { width: 100%; height: 100%; object-fit: cover; display: block }
#make .mk-fr.wait { animation: mk-shimmer 1.6s linear infinite; background: linear-gradient(100deg, #16161a 40%, rgba(240, 168, 60, .22) 50%, #16161a 60%) 0 0 / 300% 100% }
#make .mk-shot.on .mk-frames { box-shadow: 0 0 0 1.5px var(--mk-amber); border-radius: 2px }
#make .mk-stamp { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%) rotate(-9deg); padding: 1px 5px; border: 2px solid; border-radius: 3px; font: 700 13px/1.2 var(--mk-mono); letter-spacing: .1em; background: rgba(6, 6, 7, .72); white-space: nowrap }
#make .mk-stamp.ok { color: #4fc283 } #make .mk-stamp.note { color: #f0a83c }
#make .mk-beat { display: grid; gap: 12px; padding: 14px; background: var(--mk-1); border: 1px solid var(--mk-line); border-radius: var(--mk-r); min-width: 0 }
#make .mk-beat.noted { border-color: var(--mk-amber) } #make .mk-beat.ok { border-color: var(--mk-green) }
#make .mk-bh { display: flex; justify-content: space-between; gap: 8px 12px; flex-wrap: wrap; color: var(--mk-quiet); font-variant-numeric: tabular-nums }
#make .mk-bh b { color: var(--mk-ink); font-weight: 600 }
#make .mk-bh .chg { color: var(--mk-amber) }
#make .mk-bt { margin: 0; font: italic 400 18px/1.5 var(--mk-body) }
#make .mk-note { display: flex; gap: 8px; justify-content: space-between; align-items: start; font-size: 15px; line-height: 1.45; border-left: 2px solid var(--mk-amber); padding: 2px 0 2px 10px }
#make .mk-note.fixed { border-color: var(--mk-green); color: var(--mk-quiet) }
#make .mk-note.sent { border-color: var(--mk-line-2); color: var(--mk-quiet) }
#make .mk-note .mk-lbl { color: var(--mk-quiet); margin-right: 6px }
#make .mk-note button { flex: none; min-width: 44px; min-height: 44px; margin: -10px -8px -10px 0; color: var(--mk-quiet); font-size: 20px; line-height: 1 }
#make .mk-acts { display: flex; gap: 8px }
#make .mk-acts .mk-hold { flex: 1 1 auto; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none }
#make .mk-notebox { display: grid; gap: 10px; padding-top: 12px; border-top: 1px solid var(--mk-line) }
#make .mk-notebox .mk-btn.primary { flex: 1 1 auto }
#make textarea { display: block; width: 100%; min-height: 84px; background: var(--mk-bg); color: var(--mk-ink); border: 1px solid var(--mk-line-2); border-radius: var(--mk-r-s); padding: 10px; font: 400 16px/1.45 var(--mk-body) }
#make .mk-sendwrap { position: sticky; bottom: 0; z-index: 5; margin: 0 calc(-1 * var(--margin, 16px)); padding: 10px var(--margin, 16px) calc(max(var(--safe-b, 0px), 12px) + var(--tabbar-h, 0px) + 8px); background: linear-gradient(transparent, var(--mk-bg) 30%) }
#make .mk-send { display: flex; gap: 10px; align-items: center; justify-content: space-between; background: var(--mk-3); border: 1px solid var(--mk-line-2); border-radius: var(--mk-r); padding: 8px 8px 8px 14px; box-shadow: 0 10px 30px rgba(0, 0, 0, .45) }
#make .mk-send .mk-btn { flex: none }

/* the script: a typed page on cream paper */
#make .mk-paper { background: var(--mk-grain), linear-gradient(180deg, var(--mk-paper), var(--mk-paper-2)); background-blend-mode: multiply, normal; color: var(--mk-paper-ink); border-radius: var(--mk-r-s); padding: 26px clamp(16px, 5vw, 44px) 34px; box-shadow: 0 1px 0 rgba(255, 255, 255, .5) inset, 0 18px 40px rgba(0, 0, 0, .35); font: 400 16px/1.6 var(--mk-type); max-width: 74ch; justify-self: center; width: 100%; display: grid; gap: 14px }
#make .mk-paper .mk-lbl, #make .mk-paper .mk-pq, #make .mk-paper .mk-q { color: var(--mk-paper-quiet) }
#make .mk-paper .mk-pq { font: 400 14px/1.45 var(--mk-body) }
#make .mk-paper audio { width: 100%; max-width: 520px }
#make .mk-paper p { margin: 0; padding: 6px 8px; border-radius: 2px; cursor: pointer }
#make .mk-paper p.on { background: var(--mk-mark) }
#make .mk-paper .mk-tm { color: var(--mk-paper-quiet); margin-right: 10px; font-variant-numeric: tabular-nums }
#make .mk-md { display: grid; gap: 10px }
#make .mk-md p { cursor: auto; padding: 0 }
#make .mk-md h3, #make .mk-md h4, #make .mk-md h5, #make .mk-md h6 { margin: 12px 0 0; font: 700 16px/1.4 var(--mk-type); text-transform: uppercase; letter-spacing: .04em }
#make .mk-md ul { margin: 0; padding-left: 1.3em; display: grid; gap: 6px }
#make .mk-md blockquote { margin: 0; padding: 2px 12px; border-left: 2px solid var(--mk-paper-quiet); color: var(--mk-paper-quiet) }
#make .mk-md code { font: inherit; background: rgba(41, 35, 26, .1); border-radius: 3px; padding: 0 4px }
#make .mk-md .mk-row-t { color: var(--mk-paper-quiet) }

/* research and storyboard */
#make .mk-info { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; color: var(--mk-quiet) }
#make .mk-info .mk-lbl { color: var(--mk-ink) }
#make .mk-h .mk-tag, #make .mk-info .mk-tag, #make .mk-story .mk-tag { white-space: normal; max-width: 100% }
#make .mk-tag.approved { color: var(--mk-green); border-color: currentColor }
#make .mk-source { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; font-size: 15px; color: var(--mk-ink); text-decoration: underline; text-underline-offset: 3px }
#make .mk-file { min-width: 0; border: 1px solid var(--mk-line); border-radius: var(--mk-r); background: var(--mk-1) }
#make .mk-file summary { padding: 13px 14px; min-height: 44px; cursor: pointer }
#make .mk-file .mk-paper { margin: 0 auto 10px; box-shadow: none }
#make .mk-rows { display: grid; grid-template-columns: max-content minmax(0, 1fr); column-gap: 12px }
#make .mk-story { display: grid; grid-column: 1 / -1; grid-template-columns: auto minmax(0, 1fr); grid-template-columns: subgrid; align-items: start; column-gap: 12px; padding: 12px 0; border-top: 1px solid var(--mk-line) }
#make .mk-lines { display: grid; gap: 6px; line-height: 1.4; max-width: 74ch }
#make .mk-lines .mk-tag { letter-spacing: .03em; padding: 2px 6px }
#make .mk-stills { display: flex; justify-content: center; gap: 4px }
#make .mk-still { display: block; width: clamp(44px, 12vw, 68px); aspect-ratio: 9 / 16; background: var(--mk-2); border-radius: var(--mk-r-s); outline: 1px solid var(--mk-line) }
#make .mk-still:only-child { width: clamp(56px, 17vw, 78px) }
#make .mk-still img { display: block; width: 100%; height: 100%; object-fit: cover; border-radius: inherit }
#make .mk-zoom { padding: 0; margin: 0; border: 0; width: 100%; height: 100%; max-width: none; max-height: none; background: var(--mk-film) }
#make .mk-zoom button, #make .mk-zoom img { display: block; width: 100%; height: 100%; object-fit: contain; cursor: zoom-out }

/* covers and captions */
#make .mk-covers { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 10px }
#make .mk-covers figure { margin: 0; display: grid; gap: 6px }
#make .mk-covers img { width: 100%; border-radius: var(--mk-r-s); background: var(--mk-2); outline: 1px solid var(--mk-line); display: block }
#make .mk-covers figcaption { color: var(--mk-quiet) }
#make .mk-cap { display: grid; gap: 6px; padding: 12px 14px; background: var(--mk-1); border: 1px solid var(--mk-line); border-radius: var(--mk-r) }
#make .mk-cap .mk-lbl { color: var(--mk-quiet) }
#make .mk-cap pre { margin: 0; white-space: pre-wrap; font: 400 16px/1.5 var(--mk-body); max-width: 70ch }

/* motion: a staggered rise on a fresh screen, an amber pulse on live work, light along the rail, a shimmer on frames */
#make .mk-rise > * { animation: mk-rise .42s cubic-bezier(.16, 1, .3, 1) both }
#make .mk-rise > *:nth-child(2) { animation-delay: 40ms } #make .mk-rise > *:nth-child(3) { animation-delay: 80ms }
#make .mk-rise > *:nth-child(4) { animation-delay: 120ms } #make .mk-rise > *:nth-child(n+5) { animation-delay: 160ms }
@keyframes mk-rise { from { opacity: 0; transform: translateY(8px) } }
@keyframes mk-pulse { 50% { opacity: .35 } }
@keyframes mk-travel { 60%, 100% { transform: translateX(100%) } }
@keyframes mk-shimmer { to { background-position: -300% 0 } }
@media (prefers-reduced-motion: reduce) { #make *, #make *::after { animation: none !important } }`;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);

  // ---------- drafts: notes the creator has made on a cut but not sent. Text survives a reload; held audio lives in memory.
  const blobs = new Map(); // draft key -> Blob
  function loadDrafts() { try { return JSON.parse(keep("studio.make.drafts") || "{}") || {} } catch (e) { return {} } }
  const saveDrafts = () => keep("studio.make.drafts", JSON.stringify(M.drafts));
  const draftsOf = (cutId) => (M.drafts[cutId] = M.drafts[cutId] || []);

  // ---------- data
  let featuresFetch = null;
  function ensureFeatures() {
    if (window.STUDIO_FEATURES !== undefined || featuresFetch) return featuresFetch;
    if (typeof fetch !== "function") { window.STUDIO_FEATURES = { agentsBoard: false }; return null; }
    featuresFetch = fetch("/api/config", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg) => {
        if (window.STUDIO_FEATURES === undefined) window.STUDIO_FEATURES = { agentsBoard: Boolean(cfg && cfg.features && cfg.features.agentsBoard) };
      })
      .catch(() => {
        if (window.STUDIO_FEATURES === undefined) window.STUDIO_FEATURES = { agentsBoard: false };
      })
      .then(() => { render(); });
    return featuresFetch;
  }
  async function start() {
    ensureFeatures();
    const use = window.claude && window.claude.use;
    if (!use) return;
    const db = await use("db");
    if (!db) return;
    M.db = db;
    const docs = (s) => s.docs.map((d) => ({ id: d.id, ...d.data() }));
    db.collection("make").onSnapshot((s) => { M.make = docs(s); M.loaded = true; render() });
    db.collection("stages").onSnapshot((s) => { M.stages = Object.fromEntries(docs(s).map((d) => [d.id, d])); render() });
    // What each video took (the usage document the Numbers tab also reads): cost, time and the scorecard.
    db.collection("meta").onSnapshot((s) => { const u = docs(s).find((d) => d.id === "usage"); M.usage = Object.fromEntries(((u && u.videos) || []).map((v) => [v.video, v])); render() });
    db.collection("cuts").onSnapshot((s) => { M.cuts = Object.fromEntries(docs(s).map((d) => [d.id, d])); render() });
    db.collection("cutnotes").onSnapshot((s) => { M.sent = docs(s); render() });
    // His Approve / Ask for changes taps on a video's page (requests/gate-<project>-<gate>), until the Mac applies them
    db.collection("requests").onSnapshot((s) => { M.gateTaps = Object.fromEntries(docs(s).filter((d) => d.kind === "gate").map((d) => [`${d.project}:${d.gate}`, d])); render() });
    // #51: work queued for the Mac (DaVinci, GPU, its signed-in browser); an item paused on one says so
    db.collection("macjobs").onSnapshot((s) => { M.jobs = docs(s); render() });
  }
  const JOB = { "browser-read": "a read in your signed-in browser", "resolve-render": "a DaVinci Resolve render", "gpu-analysis": "footage analysis", "library-push": "a library upload" };
  const macWait = (p) => { const j = (M.jobs || []).find((j) => j.project === p.id && ["queued", "claimed", "running", "retrying"].includes(j.status)); return j ? (JOB[j.kind] || String(j.runbook || "a job").replace(/-/g, " ")) : null };

  const NEXT_SHOW = 5; // Up next shows the first five, so what's being made stays in view
  // Up next: the creator's picks that haven't started, his lane first (Next, Soon, not sorted, Backlog), then priority.
  function upNext() {
    let slate = [], lanes = {};
    try { slate = S.slate || []; lanes = S.lanes || {} } catch (e) {}
    const started = new Set(M.make.map((p) => p.idea).filter(Boolean));
    const lane = (r) => (lanes[r.idea] || {}).lane || r.lane || null;
    return slate.filter((r) => !started.has(r.idea))
      .map((r) => ({ ...r, laneNow: lane(r) }))
      .sort((a, b) => (LANE[a.laneNow] ?? 2) - (LANE[b.laneNow] ?? 2) || (Number(b.score) || 0) - (Number(a.score) || 0));
  }

  // A script file as readable text: headings, paragraphs, lists, quotes, bold and italics; front matter and
  // horizontal rules dropped, tables shown as plain rows. Escaped first, so nothing in the file becomes markup.
  function mdHtml(text) {
    const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<i>$2</i>").replace(/`([^`]+)`/g, "<code>$1</code>");
    const body = String(text).replace(/^---\n[\s\S]*?\n---\n/, "");
    const out = []; let para = [], list = null;
    const flush = () => { if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`); para = []; if (list) { out.push(`<ul>${list.map((li) => `<li>${inline(li)}</li>`).join("")}</ul>`); list = null; } };
    for (const raw of body.split("\n")) {
      const line = raw.trim();
      if (!line) { flush(); continue; }
      let m;
      if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flush(); const n = Math.min(6, m[1].length + 2); out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(line) || /^\|?\s*:?-{2,}/.test(line)) { flush(); continue; }
      if ((m = line.match(/^(?:[-*+]|\d+[.)])\s+(.*)$/))) { if (para.length) { out.push(`<p>${inline(para.join(" "))}</p>`); para = []; } (list = list || []).push(m[1]); continue; }
      if ((m = line.match(/^>\s?(.*)$/))) { flush(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
      if (line.startsWith("|")) { flush(); out.push(`<p class="mk-row-t">${inline(line.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).join("  ·  "))}</p>`); continue; }
      if (list) flush();
      para.push(line);
    }
    flush();
    return out.join("");
  }

  const latestCut = (p) => (p.cuts || []).map((id) => M.cuts[id]).find(Boolean) || null;

  // ---------- list: four tabs, Your turn first (2026-11-28, the creator: "break it into sections")
  // The board (2026-12-17): Moving, Parked, Not started, Published. A video that has not changed phase in three weeks
  // is parked: it keeps its place and everything made for it, and it stops asking. What waits on the creator among the moving
  // ones is marked in amber here and listed on the shell's "Waiting on you" strip.
  const LTABS = [["moving", "Moving"], ["parked", "Parked"], ["next", "Not started"], ["done", "Published"]];
  const PARK_DAYS = 21;
  const idleDays = (p) => { const t = Date.parse(`${p.moved || ""}T12:00:00`); return isNaN(t) ? null : Math.floor((Date.now() - t) / 864e5) };
  const isParked = (p) => { if (!p || p.stage === "live" || notesSent(p)) return false; const d = idleDays(p); return d != null && d > PARK_DAYS };
  const notesSent = (p) => { const c = latestCut(p); return !!c && M.sent.some((n) => n.cut === c.id) };
  const cutTap = (p) => { const t = (M.gateTaps || {})[`${p.id}:rough_cut`]; const c = latestCut(p); return t && (!c || !t.version || t.version === c.version) ? t : null };
  const cutTapOk = (p) => { const t = cutTap(p); return !!t && t.status !== "failed" };
  const sidsMove = (t) => /\b(creator|owner)('s)?\b/i.test(String(t || "")); // "Get the creator's angle", "the creator reviews the cut": his move
  const yourTurn = (p) => {
    if (p.stage === "live" || notesSent(p) || cutTapOk(p)) return false;
    const gt = gateTap(p);
    if (gt && gt.status !== "failed") return false;
    return (p.waits_on || []).length > 0 || sidsMove(p.next);
  };
  function groups() {
    const making = M.make.filter((p) => p.stage !== "live");
    const next = upNext(), shown = next.filter((r) => r.laneNow !== "backlog");
    const bySeries = (a, b) => String((a.series || {}).title || "~").localeCompare(String((b.series || {}).title || "~")) || ((a.series || {}).part ?? 99) - ((b.series || {}).part ?? 99) || String(b.updated || "").localeCompare(String(a.updated || ""));
    return {
      moving: making.filter((p) => !isParked(p)),
      parked: making.filter(isParked).sort((a, b) => String(b.moved || "").localeCompare(String(a.moved || ""))),
      next: shown, backlog: next.length - shown.length,
      done: M.make.filter((p) => p.stage === "live").sort(bySeries),
      bySeries,
    };
  }
  // One plain line on where a video stands: whose move it is, and what that move is.
  function statusLine(p) {
    const c = latestCut(p), mac = macWait(p), w = (p.waits_on || [])[0];
    if (p.stage === "live") return { k: "done", t: "Published" };
    if (notesSent(p)) return { k: "mac", t: `Your notes on cut ${c.version} are sent. An editing session fixes them within the hour.` };
    const ctap = cutTap(p);
    if (ctap && ctap.status === "failed") return { k: "turn", t: `Your approval of cut ${ctap.version || (c && c.version) || ""} didn't go through (${ctap.error || "the Mac couldn't apply it"}). Tap Approve again on the cut.` };
    if (ctap) return { k: "mac", t: `You approved cut ${ctap.version || (c && c.version) || ""}. The Mac records it within five minutes.` };
    const tap = gateTap(p);
    if (tap && tap.status === "failed") return { k: "turn", t: `Your answer on ${p.gate.what} didn't go through (${tap.error || "the Mac couldn't apply it"}). Tap again below.` };
    if (tap) return { k: "mac", t: tap.choice === "approve" ? `You approved ${p.gate.what}. The Mac records it within five minutes.` : `Your changes are sent. An agent starts on them within about ten minutes and ${p.gate.what} comes back here for you.` };
    const open = c ? (c.notes || []).filter((n) => n.version === c.version && n.status === "open").length : 0;
    if (open) return { k: "mac", t: `Fixing your ${open} note${open === 1 ? "" : "s"} on cut ${c.version}` };
    if (w) return { k: "turn", t: w };
    if (mac) return { k: "mac", t: `Waiting for the Mac: ${mac}` };
    if (sidsMove(p.next)) return { k: "turn", t: p.next };
    return { k: "doing", t: p.next ? `Next: ${p.next}` : (p.phase_label || p.phase || "In progress") };
  }

  // ---------- his answer on a gate (the angle, the script, the visual plan, the cut), right where it waits (the creator,
  // 2026-12-20: "there are several pages where it's like waiting on you? like what should i be doing here")
  const gateTap = (p) => p.gate && (M.gateTaps || {})[`${p.id}:${p.gate.key}`] || null;
  const GATE_DO = {
    topic_and_angle: { read: "Read the recommended angle below. If it's right, approve it and the script comes next, written with you. If not, say what to change and an agent reworks it.", tab: "research", show: "Show me the angle" },
    script: { read: "Read the script below. If every line sounds like you, approve it; or say what to change and an agent reworks the draft.", tab: "script", show: "Show me the script" },
    visual_direction: { read: "Look over the storyboard below. Approve it and the graphics get made to it; or say what to change and an agent reworks the plan.", tab: "visuals", show: "Show me the plan" },
  };
  function gateHtml(p, tab, cut) {
    const g = p.gate, d = g && GATE_DO[g.key], tap = gateTap(p);
    if (d && (!tap || tap.status === "failed")) {
      return `<div class="mk-gate"><span class="mk-q">${esc(d.read)}</span>
        ${tab !== d.tab ? `<button class="mk-btn" data-itab="${d.tab}">${esc(d.show)}</button>` : ""}
        <div class="mk-actions"><button class="mk-btn primary" id="mkApprove">Approve ${esc(g.what)}</button><button class="mk-btn" id="mkChange">Ask for changes</button></div>
        <div class="mk-change" id="mkChangeBox" hidden><textarea id="mkChangeText" rows="3" placeholder="What should change? An agent reads exactly this."></textarea>
          <button class="mk-btn primary" id="mkChangeSend">Send to an agent</button></div></div>`;
    }
    if (g && tap && tap.status !== "failed") return "";
    // Never leave an amber "Your turn" box with nothing to tap: point at the cut, the Release posts, or hand a note to an agent.
    const w = String((p.waits_on || [])[0] || p.next || "");
    if (cut && !p.cut_approved && tab !== "edit") {
      return `<div class="mk-gate"><span class="mk-q">Watch the cut to approve it as-is or leave notes on specific beats.</span>
        <button class="mk-btn primary" data-itab="edit">Open the cut</button></div>`;
    }
    if (/send it|post/i.test(w)) {
      return `<div class="mk-gate"><span class="mk-q">${tab === "publish" ? "Tap a post below to preview it and tap Post now or Schedule." : "Open Release to preview each post and tap Post now or Schedule."}</span>
        ${tab !== "publish" ? `<button class="mk-btn primary" data-itab="publish">Open Release</button>` : ""}</div>`;
    }
    if (!window.STUDIO_FEATURES?.agentsBoard) return "";
    return `<div class="mk-gate"><span class="mk-q">Tell an agent how you want to handle this and it picks it up from the board.</span>
      <div class="mk-actions"><button class="mk-btn" id="mkReply">Reply to an agent</button></div>
      <div class="mk-change" id="mkReplyBox" hidden><textarea id="mkReplyText" rows="3" placeholder="What should the agent do?"></textarea>
        <button class="mk-btn primary" id="mkReplySend">Send to an agent</button></div></div>`;
  }
  async function sendGate(p, choice, note, btn, gateKey, extra) {
    const key = gateKey || (p.gate && p.gate.key);
    if (!M.db || !key) return;
    btn.disabled = true;
    try {
      await M.db.collection("requests").doc(`gate-${p.id}-${key}`.slice(0, 200)).set({ kind: "gate", project: p.id, gate: key, choice, note: note || "", title: titleOf(p), ...(extra || {}), status: "requested", requested_at: new Date().toISOString() });
      toast(choice === "approve" ? `Approved. The Mac records it within five minutes.` : "Sent. An agent starts on your changes within about ten minutes.");
    } catch (e) {
      btn.disabled = false;
      toast(`Not sent: ${e && e.message || "the database didn't answer"}. Try again.`);
    }
  }
  function wireGate(p) {
    const ok = $("mkApprove"), ch = $("mkChange");
    if (ok) {
      ok.onclick = () => {
        if (ok.dataset.sure) return sendGate(p, "approve", "", ok);
        ok.dataset.sure = "1"; ok.textContent = "Tap again to approve";
        setTimeout(() => { if (ok.isConnected) { delete ok.dataset.sure; ok.textContent = `Approve ${p.gate.what}` } }, 4000);
      };
      ch.onclick = () => { const box = $("mkChangeBox"); box.hidden = !box.hidden; if (!box.hidden) $("mkChangeText").focus() };
      $("mkChangeSend").onclick = () => {
        const t = $("mkChangeText").value.trim();
        if (!t) { toast("Say what should change first."); return }
        sendGate(p, "change", t, $("mkChangeSend"));
      };
    }
    const rep = $("mkReply");
    if (rep) {
      rep.onclick = () => { const box = $("mkReplyBox"); box.hidden = !box.hidden; if (!box.hidden) $("mkReplyText").focus() };
      $("mkReplySend").onclick = async () => {
        const t = $("mkReplyText").value.trim(), btn = $("mkReplySend");
        if (!t || !M.db) { toast("Write what the agent should do first."); return }
        btn.disabled = true;
        try {
          const text = `${titleOf(p)}: ${t}\nProject: workspace/1-Projects/${p.id}. Sent from Studio's video page.`;
          await M.db.collection("requests").doc(`board-task-${Date.now()}`).set({ kind: "board-task", text, for: null, title: `${titleOf(p)}: ${t.split("\n")[0]}`.slice(0, 140), status: "requested", requested_at: new Date().toISOString() });
          toast("Sent to the board. Antigravity starts on it within about ten minutes.");
          $("mkReplyText").value = ""; $("mkReplyBox").hidden = true; btn.disabled = false;
        } catch (e) {
          btn.disabled = false;
          toast(`Not sent: ${e && e.message || "the database didn't answer"}. Try again.`);
        }
      };
    }
  }

  function renderList(root) {
    const g = groups();
    const tab = M.ltab && g[M.ltab] ? M.ltab : "moving";
    const count = { moving: g.moving.length, parked: g.parked.length, next: g.next.length, done: g.done.length };
    const head = (label, n) => `<h3 class="mk-h">${label} <span class="num">${n}</span></h3>`;
    let body = "";
    if (!M.loaded) body = `<div class="mk-empty">Loading…</div>`;
    // Moving: by stage, the ones nearest to going out first; inside a stage, what waits on the creator first.
    else if (tab === "moving") body = g.moving.length ? [...STAGES].reverse().map(([k, label]) => {
        const items = g.moving.filter((p) => p.stage === k).sort((a, b) => yourTurn(b) - yourTurn(a) || g.bySeries(a, b));
        return items.length ? `${head(label, items.length)}<div class="mk-cards">${items.map(cardHtml).join("")}</div>` : "";
      }).join("") : `<div class="mk-empty">Nothing is moving. Parked holds what stopped; Not started holds your picks.</div>`;
    else if (tab === "parked") body = g.parked.length ? `<p class="mk-hint">Not touched in over three weeks, so they stopped asking. Everything made for them is kept. Open one and say go to pick it up again.</p>
        <div class="mk-group">${g.parked.map((x) => itemRow(x)).join("")}</div>` : `<div class="mk-empty">Nothing is parked.</div>`;
    else if (tab === "next") body = (g.next.length ? `<p class="mk-hint">Your picks that haven't started, in your order: lane first, then priority. Tap one to start it or change its lane.</p>
        <div class="mk-group">${g.next.slice(0, M.nextAll ? g.next.length : NEXT_SHOW * 2).map((r, i) => `<button class="mk-row num" data-idea="${esc(r.idea)}"><span class="mk-n">${String(i + 1).padStart(2, "0")}</span><span class="mk-b"><span class="mk-t">${esc(r.title)}</span>
          <span class="mk-s">${esc(ROUTE[r.route] || r.route || "Format not chosen")}${r.score != null ? ` · priority ${esc(Math.round(r.score))}` : ""}${r.laneNow ? "" : " · not sorted"}</span></span>
          ${asked(r) ? `<span class="mk-tag strong">${asked(r)}</span>` : r.laneNow ? `<span class="mk-tag${r.laneNow === "next" ? " strong" : ""}">${esc(LANE_LABEL[r.laneNow])}</span>` : CHEV}</button>`).join("")}</div>
        ${!M.nextAll && g.next.length > NEXT_SHOW * 2 ? `<button class="mk-btn mk-more" data-next-all>Show all ${g.next.length}</button>` : ""}`
        : `<div class="mk-empty">Nothing picked and waiting. Say Make on an idea in Ideas and it lines up here.</div>`)
        + (g.backlog ? `<p class="mk-hint">${g.backlog} more in Backlog (Ideas, Picked).</p>` : "");
    else body = g.done.length ? `<p class="mk-hint">Each keeps its cuts, script, covers and captions.</p><div class="mk-group">${g.done.map((x) => itemRow(x)).join("")}</div>` : `<div class="mk-empty">Nothing published from here yet.</div>`;
    root.innerHTML = `<div class="mk-tabs" role="tablist" aria-label="Make">${LTABS.map(([k, l]) => `<button role="tab" data-ltab="${k}" aria-selected="${tab === k}">${l}${count[k] ? `<span class="num">${count[k]}</span>` : ""}</button>`).join("")}</div>
      <section class="mk-sec${M.rise ? " mk-rise" : ""}">${body}</section>
`;
    M.rise = false; // the rise plays on a fresh screen, never on the Mac's refreshes
    root.querySelectorAll("[data-ltab]").forEach((b) => (b.onclick = () => { M.ltab = b.dataset.ltab; keep("studio.make.tab", M.ltab); M.rise = true; render(); try { scrollTo(0, 0) } catch (e) {} }));
    root.querySelectorAll("[data-idea]").forEach((b) => (b.onclick = () => {
      if (window.studioOpenIdea) window.studioOpenIdea(b.dataset.idea);
      else if (typeof openIdea === "function") openIdea(b.dataset.idea);
    }));
    const more = root.querySelector("[data-next-all]");
    if (more) more.onclick = () => { M.nextAll = true; render() };
    root.querySelectorAll("[data-make]").forEach((b) => (b.onclick = () => openItem(b.dataset.make)));
  }

  const still = (p) => p.media && p.media.url ? `<img src="${esc(p.media.url)}" alt="" loading="lazy">` : "";
  const shortDate = (t) => { const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(t)) ? t + "T12:00" : String(t).replace(" ", "T")); return isNaN(d) ? String(t) : d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) };
  const cap = (t) => { t = String(t || ""); return t.charAt(0).toUpperCase() + t.slice(1) };
  const phase = (p) => cap(p.phase_label || p.phase);
  const seriesName = (t) => String(t || "").replace(/\s*\([^)]*\)\s*/g, " ").trim();
  // "How AI Learns, Part 5: Who grades its practice" under its series line reads as "Who grades its practice"
  const titleOf = (p) => p.series && p.series.part ? String(p.title || "").replace(/^.*?\bPart\s*\d+\s*[:\-–]\s*/i, "") || p.title : p.title;
  const kicker = (p) => p.series ? `<span class="mk-kick">${esc(seriesName(p.series.title))}${p.series.part ? ` · Part ${esc(p.series.part)}${p.series.of ? " of " + esc(p.series.of) : ""}` : ""}</span>` : "";
  const meta = (p, bare) => `<span class="mk-s">${esc(KIND[p.kind] || p.kind || "")}${p.stage === "live" || bare ? "" : ` · ${esc(phase(p))}`}</span>`;
  const you = (t) => { const r = String(t || "").replace(/\bSid reviews\b/g, "You review").replace(/\bSid's\b/g, "your").replace(/\bSid\b/g, "you").replace(/\bhis\b/g, "your").replace(/\bhim\b/g, "you").replace(/\bhe\b/g, "you"); return r.charAt(0).toUpperCase() + r.slice(1) };
  const DOT = `<i class="mk-dot" aria-hidden="true"></i>`;
  const statusHtml = (st) => st.k === "done" ? "" : `<span class="mk-st ${st.k}">${DOT}<span>${esc(you(st.t))}</span></span>`;
  const CHEV = `<svg class="mk-chev" viewBox="0 0 8 14" aria-hidden="true"><path d="M1 1l6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  // A small stage rail on every card: done in green, the stage it is in in amber (grey when parked).
  function miniRail(p) {
    const live = p.stage === "live", at = STAGES.findIndex(([k]) => k === p.stage);
    return `<span class="mk-mini" role="img" aria-label="${live ? "Published" : `Stage ${at + 1} of 6: ${(STAGES[at] || ["", ""])[1]}`}">${STAGES.map((_, i) => `<i class="${live || (at >= 0 && i < at) ? "done" : i === at ? "now" : ""}"></i>`).join("")}</span>`;
  }
  const idleText = (p) => { const d = idleDays(p); return d == null ? "" : d < 1 ? "moved today" : d === 1 ? "moved yesterday" : d < 60 ? `idle ${d} days` : `idle ${Math.round(d / 30)} months` };
  // Moving: a slate card with the still, the rail and one line, ruled in amber when the next move is the creator's.
  function cardHtml(p) {
    const st = statusLine(p), img = still(p), mine = yourTurn(p);
    return `<button class="mk-card${mine ? " turn" : ""}${img ? "" : " bare"}" data-make="${esc(p.id)}">${img ? `<span class="mk-still">${img}</span>` : ""}
      <span class="mk-b">${kicker(p)}<span class="mk-t">${esc(titleOf(p))}</span>${miniRail(p)}<span class="mk-s">${esc(KIND[p.kind] || p.kind || "")} · ${esc(phase(p))}</span>
      ${mine ? `<span class="mk-do">${DOT}<span>${esc(you(st.t))}</span></span>` : statusHtml(st)}</span>${CHEV}</button>`;
  }
  // Parked and Published: a row in a grouped list, the still only when there is one. A parked row says how long
  // it has sat and where it stopped, and asks for nothing.
  function itemRow(p) {
    const st = statusLine(p), img = still(p), park = isParked(p);
    return `<button class="mk-row${park ? " parked" : ""}${img ? "" : " bare"}" data-make="${esc(p.id)}">${img ? `<span class="mk-th">${img}</span>` : ""}
      <span class="mk-b">${kicker(p)}<span class="mk-t">${esc(titleOf(p))}</span>${miniRail(p)}${park ? `<span class="mk-s">${esc(phase(p))} · ${esc(idleText(p))}</span>` : meta(p) + statusHtml(st)}</span>${CHEV}</button>`;
  }

  // ---------- one item's page
  // In the new app (#52) the open item lives in the address (#/make?project=<id>), so the Make tab opens on the list,
  // a link or a notification lands on its item, and reopening the app keeps the place. The classic page keeps storage.
  const inShell = () => !!window.STUDIO_OWN_CHROME;
  const setHash = (h) => { if (location.hash !== h) location.hash = h; };
  function openItem(id) { M.open = id; keep("studio.make.open", id); M.rise = true; if (inShell()) setHash(`#/make?project=${encodeURIComponent(id)}`); render(); try { scrollTo(0, 0) } catch (e) {} }
  function closeItem() { M.open = null; keep("studio.make.open", null); M.rise = true; stopGrab(); if (inShell()) setHash("#/make"); render() }

  // The stage rail is the page's navigation (2026-12-17): six stages, done in green, the one the video is in in
  // amber with light travelling along it. Tap a stage to see what it produced.
  const PAGE = [["research", "Research"], ["script", "Script"], ["visuals", "Visuals"], ["edit", "Cut"], ["packaging", "Package"], ["publish", "Release"]];
  const postsOf = (p) => { let all = []; try { all = S.pieces || [] } catch (e) {} return all.filter((x) => x.project === p.id) };
  const holds = (p, cut, k) => {
    if (k === "research" || k === "visuals") return !!M.stages[p.id]?.[k];
    const sc = p.script || {};
    return k === "script" ? !!(sc.text || (sc.paragraphs || []).length) : k === "edit" ? !!cut : k === "packaging" ? !!((p.covers || []).length || (p.captions || []).length)
      : k === "publish" ? !!((p.platforms || []).length || postsOf(p).length) : false;
  };
  // Opens on an unapproved cut, else on the stage that waits on the creator's gate, else on the newest stage with content.
  function itabOf(p, cut) {
    if (M.itab[p.id]) return M.itab[p.id];
    if (p.stage === "live") return holds(p, cut, "publish") ? "publish" : cut ? "edit" : "script";
    if (cut && !p.cut_approved) return "edit";
    if (p.gate && p.gate.stage) return p.gate.stage;
    if (cut) return "edit";
    const at = PAGE.findIndex(([k]) => k === p.stage);
    for (let i = Math.max(0, at); i >= 0; i--) if (holds(p, cut, PAGE[i][0])) return PAGE[i][0];
    return p.stage && PAGE.some(([k]) => k === p.stage) ? p.stage : "research";
  }
  function railHtml(p, cut, tab) {
    const live = p.stage === "live", at = PAGE.findIndex(([k]) => k === p.stage);
    return `<div class="mk-rail" role="tablist" aria-label="Stages">${PAGE.map(([k, label], i) => {
      const s = live || (at >= 0 && i < at) ? "done" : i === at ? "now" : "todo";
      return `<button role="tab" class="${s}" data-itab="${k}" aria-selected="${tab === k}"${s === "now" ? ' aria-current="step"' : ""}><i></i><span>${String(i + 1).padStart(2, "0")} ${label}</span></button>`;
    }).join("")}</div>`;
  }
  const POST = { posted: "Live", scheduled: "Scheduled", planned: "Planned", ready: "Ready to post", approved: "Approved", draft: "Draft", "in-production": "Being made" };
  const count = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 10000 ? Math.round(n / 1000) + "K" : Math.round(n).toLocaleString();

  const sub = (label) => `<h3 class="mk-h">${label}</h3>`;
  // What the video took, under every stage: model use at list price, hours, his notes per review round, views.
  function tookHtml(p) {
    const v = (M.usage || {})[p.id];
    if (!v) return "";
    const s = v.score || {}, n = s.notes, c = s.critic, w = s.views, a = s.approved;
    const h = (x) => `${x >= 10 ? Math.round(x) : x} h`;
    const tags = [
      v.total_usd ? `$${Math.round(v.total_usd).toLocaleString()} of model use` : "",
      v.agent_hours ? `${h(v.agent_hours)} agent working` : "",
      v.sid_hours ? `${h(v.sid_hours)} from you` : "",
      v.calendar_days != null ? `${v.calendar_days} days to first post` : "",
      n && n.rounds ? `${n.notes} note${n.notes === 1 ? "" : "s"} in ${n.rounds} review round${n.rounds === 1 ? "" : "s"}` : "",
      a && a.version ? `approved at version ${a.version}` : "",
      c && c.picks ? `critic agreed with ${c.agreed} of ${c.picks} of your picks` : "",
      w && w.x_usual != null ? `${w.x_usual}x your usual views` : "",
    ].filter(Boolean);
    if (!tags.length) return "";
    return `<section class="mk-sec">${sub("What it took")}<div class="mk-tags">${tags.map((x) => `<span class="mk-tag">${esc(x)}</span>`).join("")}</div>
      <span class="mk-pq">Dollars are what the same tokens cost at list price, not a bill.${v.partial ? " This video started before the records did, so its early work is missing." : ""}</span></section>`;
  }
  function approvalTag(status, active = true) {
    if (status === "approved") return '<span class="mk-tag approved">Approved</span>';
    if (status === "pending") return active ? '<span class="mk-tag accent">Waiting on you</span>' : '<span class="mk-tag">Not ready yet</span>';
    return status ? `<span class="mk-tag">${esc(status)}</span>` : "";
  }
  function filesHtml(files) {
    if (!files?.length) return "";
    return `<section class="mk-sec">${sub("Files")}${files.map((d) => `<details class="mk-file">
      <summary class="mk-lbl">${esc(d.title || d.path)}${d.cut ? " · Shortened" : ""}</summary>
      <div class="mk-paper"><div class="mk-md">${mdHtml(d.text || "")}</div></div>
    </details>`).join("")}</section>`;
  }

  function sourceLink(url) {
    if (typeof url !== "string" || !url.startsWith("https://")) return "";
    try {
      const link = new URL(url);
      return `<a class="mk-source" href="${esc(link.href)}" target="_blank" rel="noopener">${esc(link.hostname)}</a>`;
    } catch { return "" }
  }
  function researchHtml(r, p) {
    const a = r.angle;
    const section = (label, rows) => rows?.length ? `<section class="mk-sec">${sub(label)}${rows.join("")}</section>` : "";
    const source = (c) => {
      const link = sourceLink(c.url);
      return `<div class="mk-cap"><div>${esc(c.text)}</div>${link || c.tested ? `<div class="mk-info">${link}${c.tested ? '<span class="mk-tag">Tested by you</span>' : ""}</div>` : ""}</div>`;
    };
    const rows = [["One idea", a && a.one_idea], ["Result", a && a.result], ["Proof", a && a.proof], ["You said", a && a.said]].filter(([, text]) => text);
    if (a && a.proposal && !a.one_idea) rows.unshift([a.status === "approved" ? "The angle" : "What the agent recommends", a.proposal]);
    const active = !!(p && p.gate && p.gate.key === "topic_and_angle");
    return (a ? `<section class="mk-sec">${sub("Angle " + approvalTag(a.status, active))}<div class="mk-paper">
      ${rows.map(([label, text]) => `<div><div class="mk-lbl">${label}</div>${esc(text)}</div>`).join("")
        || `<div class="mk-q">${r.docs?.length ? "The angle is written up in the files below. Open them to read it." : "No angle written yet."}</div>`}
    </div></section>` : "")
      + section("Your take", r.take?.map((t) => `<div class="mk-cap"><div class="mk-q">${esc(t.question)}</div><div>${esc(t.said)}</div></div>`))
      + section("Claims", r.claims?.map(source))
      + section("Background sources", r.background?.map(source))
      + filesHtml(r.docs) || '<div class="mk-empty">No research yet.</div>';
  }

  const stamp = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  function storyRow(b) {
    const frames = (b.frames || []).filter((url) => typeof url === "string" && /^\/(?![\\/])/.test(url) && !/[\t\r\n]/.test(url));
    const start = Number.isFinite(b.start) ? stamp(b.start) : "", end = Number.isFinite(b.end) ? stamp(b.end) : "";
    const time = start && end ? `${start}–${end}` : start ? "From " + start : end ? "Until " + end : "";
    const tags = [b.layout, b.device, b.face && "Presenter", b.hero && "Key beat"].filter(Boolean);
    return `<article class="mk-story"><div class="mk-stills">${frames.map((url, i) =>
      `<button class="mk-still" aria-label="Enlarge ${esc(b.id)} picture ${i + 1}"><img loading="lazy" src="${esc(url)}" alt=""></button>`
    ).join("") || '<span class="mk-still" aria-hidden="true"></span>'}</div>
      <div class="mk-lines"><div class="mk-info"><span class="mk-lbl">${esc(b.id)}</span>${time ? `<span class="mk-q">${time}</span>` : ""}</div>
        ${b.words ? `<div>${esc(b.words)}</div>` : ""}${b.picture ? `<div class="mk-q">${esc(b.picture)}</div>` : ""}
        ${tags.length ? `<div class="mk-tags">${tags.map((t) => `<span class="mk-tag">${esc(t)}</span>`).join("")}</div>` : ""}
      </div></article>`;
  }
  function visualsHtml(v, p) {
    const info = [v.style, v.lane, Number.isFinite(v.runtime_s) && stamp(v.runtime_s)].filter(Boolean);
    const approval = v.approval, rows = (v.beats || []).map(storyRow).join("");
    const active = !!(p && p.gate && p.gate.key === "visual_direction");
    return `<section class="mk-sec">${sub("Storyboard")}<div class="mk-info">
      ${info.length ? `<span class="mk-lbl">${esc(info.join(" · "))}</span>` : ""}
      ${approval?.status ? `<span class="mk-info mk-q">Plan ${approvalTag(approval.status, active)}${approval.at ? esc(shortDate(approval.at)) : ""}</span>` : ""}
      <span class="mk-q">${esc(v.frames_line || (v.frames_from ? "Pictures from cut " + v.frames_from : "No cut yet: the plan in words"))}</span></div>
      ${v.style_note ? `<div class="mk-q">${esc(v.style_note)}</div>` : ""}
      ${rows ? `<div class="mk-rows">${rows}</div>` : v.docs?.length ? "" : '<div class="mk-empty">No beats yet.</div>'}
      <dialog class="mk-zoom" aria-label="Storyboard picture"><button aria-label="Close picture"><img alt=""></button></dialog>
    </section>${filesHtml(v.docs)}`;
  }
  function wireStills(root) {
    const zoom = root.querySelector(".mk-zoom");
    zoom.onclick = () => zoom.close();
    root.querySelectorAll("button.mk-still").forEach((btn) => (btn.onclick = () => {
      zoom.querySelector("img").src = btn.querySelector("img").getAttribute("src");
      zoom.showModal();
    }));
  }

  // Each video's page: a slate (title, series, format), the stage rail, one status line, then the chosen stage.
  function renderItem(root, p) {
    const cuts = (p.cuts || []).map((id) => M.cuts[id]).filter(Boolean);
    const cutId = M.cut[p.id] && M.cuts[M.cut[p.id]] ? M.cut[p.id] : cuts[0] && cuts[0].id;
    const cut = cutId ? M.cuts[cutId] : null;
    const sc = p.script || {}, st = statusLine(p), tab = itabOf(p, cut), mac = macWait(p);
    const more = (p.waits_on || []).slice(1);
    const stage = M.stages[p.id] || {};
    const at = PAGE.findIndex(([k]) => k === p.stage), ti = PAGE.findIndex(([k]) => k === tab);
    const notYet = (what) => `<div class="mk-empty">${p.stage !== "live" && at >= 0 && ti > at ? `This video hasn't reached this stage. ${what} show${what.endsWith("s") ? "" : "s"} here once ${what.endsWith("s") ? "they are" : "it is"} made.` : `${what} ${what.endsWith("s") ? "are" : "is"} not in Studio yet: ${what.endsWith("s") ? "they live" : "it lives"} in the project's folder on the Mac.`}</div>`;
    let body;
    if (tab === "edit") body = cut ? cutSection(p, cuts, cut) : `<div class="mk-empty">No cut to review yet.${p.next ? " " + esc(you(p.next)) + "." : ""}</div>`;
    else if (tab === "script") body = `<section class="mk-sec"><div class="mk-paper">${sc.source ? `<span class="mk-lbl">${esc(sc.source)}</span>` : ""}
        ${sc.audio ? `<audio id="mkRead" controls preload="metadata" src="${esc(sc.audio)}"></audio><span class="mk-pq">Read-along in the local voice (scratch read, not the narration). Tap a paragraph to hear it.</span>` : ""}
        <div id="mkParas">${(sc.paragraphs || []).map((q, i) => `<p data-i="${i}" data-t="${q.t ?? ""}">${q.t != null ? `<span class="mk-tm">${Math.floor(q.t / 60)}:${String(Math.floor(q.t % 60)).padStart(2, "0")}</span>` : ""}${esc(q.text)}</p>`).join("") || (sc.text ? `<div class="mk-md">${mdHtml(sc.text)}</div>` : `<span class="mk-lbl">No script yet.</span>`)}</div>
      </div></section>`;
    else if (tab === "packaging") body = `<section class="mk-sec">${sub("Covers")}${(p.covers || []).length ? `<div class="mk-covers">${p.covers.map((c) => `<figure><img src="${esc(c.url)}" alt="${esc(c.label)}" loading="lazy"><figcaption>${esc(c.label)}</figcaption></figure>`).join("")}</div>` : `<div class="mk-empty">No covers yet.</div>`}</section>
      <section class="mk-sec">${sub("Captions")}${(p.captions || []).length ? p.captions.map((c) => `<div class="mk-cap"><span class="mk-lbl">${platLabel(c.platform)}${c.label ? " · " + esc(c.label) : ""}</span><pre>${esc(c.text)}</pre></div>`).join("") : `<div class="mk-empty">No captions drafted yet.</div>`}</section>`;
    else if (tab === "publish") {
      const posts = postsOf(p).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      body = `<section class="mk-sec">${sub("Where it goes")}${(p.platforms || []).length ? `<div class="mk-tags">${p.platforms.map((x) => `<span class="mk-tag">${platLabel(x)}</span>`).join("")}</div>` : `<div class="mk-empty">No platforms chosen yet.</div>`}</section>
      <section class="mk-sec">${sub(`Posts <span class="num">${posts.length || ""}</span>`)}${posts.length ? `<div class="mk-group">${posts.map((x) => { const v = (x.metrics || {}).views; return `<button class="mk-row bare post" data-piece="${esc(x.id)}"><span class="mk-b"><span class="mk-s">${platLabel(x.platform)}${x.date ? " · " + esc(shortDate(x.date)) : ""}</span>
          <span class="mk-st${x.status === "posted" ? " live" : ""}">${DOT}<span>${esc(POST[x.status] || x.status || "")}${v != null ? ` · ${count(v)} views` : ""}</span></span></span>${CHEV}</button>` }).join("")}</div>` : `<div class="mk-empty">Nothing is planned or posted for this video yet.</div>`}</section>`;
    }
    else if (tab === "research") body = stage.research ? researchHtml(stage.research, p) : notYet("The research brief");
    else body = stage.visuals ? visualsHtml(stage.visuals, p) : notYet("The storyboard");
    root.innerHTML = `<div class="mk-page">
      <div class="mk-top${M.rise ? " mk-rise" : ""}"><button class="mk-btn plain mk-back" id="mkBack">‹ ${esc(window.studioBackLabel ? window.studioBackLabel("Board") : "Board")}</button>
        <div class="mk-slate"><span class="mk-clap" aria-hidden="true"></span><div class="mk-b">${kicker(p)}<h2>${esc(titleOf(p))}</h2>
          <span class="mk-s">${esc(KIND[p.kind] || p.kind || "")} · ${esc(phase(p))}${p.visual_style ? " · " + esc(cap(p.visual_style)) : ""}${isParked(p) ? " · parked, " + esc(idleText(p)) : ""}</span></div></div>
        <div class="mk-status ${st.k}"><span class="mk-lbl">${st.k === "turn" ? "Your turn" : st.k === "mac" ? "With the Mac" : st.k === "done" ? "Done" : "In progress"}</span><span>${esc(you(st.t))}</span>
          ${more.length ? `<ul class="mk-list">${more.map((w) => `<li>${esc(you(w))}</li>`).join("")}</ul>` : ""}
          ${mac && st.k !== "mac" ? `<span class="mk-q">Also waiting for the Mac: ${esc(mac)}</span>` : ""}
          ${st.k === "turn" ? gateHtml(p, tab, cut) : ""}</div>
      </div>
      ${railHtml(p, cut, tab)}
      ${body}
      ${tookHtml(p)}
    </div>`;
    M.rise = false;
    // Back returns to where the creator came from (a strip row, a notification, the board); the classic page closes the item.
    $("mkBack").onclick = () => (inShell() && window.studioBack ? window.studioBack("#/make") : closeItem());
    root.querySelectorAll("[data-itab]").forEach((b) => (b.onclick = () => { M.itab[p.id] = b.dataset.itab; if (R) stopSpeaking(); render() }));
    root.querySelectorAll("[data-piece]").forEach((b) => (b.onclick = () => { if (window.studioOpenPiece) window.studioOpenPiece(b.dataset.piece) }));
    const rail = root.querySelector(".mk-rail"), cur = rail && rail.querySelector('[aria-selected="true"]');
    if (cur) rail.scrollLeft = Math.max(0, cur.offsetLeft - rail.offsetLeft - (rail.clientWidth - cur.offsetWidth) / 2);
    if (tab === "visuals" && stage.visuals) wireStills(root);
    wireGate(p);
    if (tab === "script") wireScript();
    if (tab === "edit" && cut) wireCut(p, cut); else stopGrab();
  }

  const platLabel = (k) => `<i class="mk-pd" style="background:${PCOL[k] || "#a0a0a9"}"></i>${esc(PLAT[k] || k)}`;

  function wireScript() {
    const a = $("mkRead"), paras = [...document.querySelectorAll("#mkParas p[data-t]")].filter((x) => x.dataset.t !== "");
    if (!a || !paras.length) return;
    paras.forEach((x) => (x.onclick = () => { a.currentTime = Number(x.dataset.t); a.play().catch(() => {}) }));
    a.ontimeupdate = () => {
      let on = null;
      paras.forEach((x) => { if (Number(x.dataset.t) <= a.currentTime + 0.05) on = x });
      paras.forEach((x) => x.classList.toggle("on", x === on));
    };
  }

  // ---------- cut review: a filmstrip of beats, and the selected beat under it
  const beats = (cut) => cut.beats || [];
  function beatNotes(cut, beat) {
    return (cut.notes || []).filter((n) => (n.beat === beat.id || n.beat_n === beat.n) && (n.version === cut.version || n.status === "open"));
  }
  function sentFor(cut, beat) {
    const out = [];
    M.sent.filter((d) => d.cut === cut.id).forEach((d) => (d.items || []).forEach((it) => { if (it.beat === beat.id) out.push(it) }));
    return out;
  }
  const selBeat = (cut) => beats(cut).find((b) => b.id === M.sel[cut.id]) || beats(cut)[0] || null;
  const beatAt = (cut, t) => beats(cut).find((x) => t >= x.start && t < x.end) || null;
  const scNo = (cut, b) => String(beats(cut).indexOf(b) + 1).padStart(2, "0");
  const secs = (b) => `${Math.max(0, (Number(b.end) || 0) - (Number(b.start) || 0)).toFixed(1)}s`;

  // Frames for the strip are cut from the cut's own video in the browser: a second, silent copy of the player seeks
  // to each frame's time and is drawn to a canvas. A card is as wide as its beat is long: one 9:16 frame for about
  // every 2.5 s, up to four. Nothing is uploaded or stored; a phone on Low Data Mode skips it and shows plain frames.
  const frames = new Map(); // "<cut>@<t>" -> data URL
  const fkey = (cut, t) => `${cut.id}@${t}`;
  function frameTimes(b) {
    const d = Math.max(0, b.end - b.start), n = Math.max(1, Math.min(4, Math.round(d / 2.5)));
    return Array.from({ length: n }, (_, i) => Math.round((b.start + (d * (i + 0.5)) / n) * 100) / 100);
  }
  const canvas = document.createElement("canvas");
  function snap(v, key) {
    if (!v.videoWidth || frames.has(key)) return;
    try {
      canvas.width = 126; canvas.height = Math.round((126 * v.videoHeight) / v.videoWidth) || 224;
      canvas.getContext("2d").drawImage(v, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/jpeg", 0.62);
      if (frames.size > 600) frames.clear();
      frames.set(key, url);
      document.querySelectorAll(`#make .mk-fr[data-f="${CSS.escape(key)}"]`).forEach((el) => { el.classList.remove("wait"); el.innerHTML = `<img src="${url}" alt="">` });
    } catch (e) {}
  }
  let grab = null; // the frame run in progress: { cut, v, need, i, timer, misses }
  function stopGrab() {
    const g = grab; grab = null;
    if (!g) return;
    clearTimeout(g.timer);
    try { g.v.removeAttribute("src"); g.v.load() } catch (e) {}
    document.querySelectorAll("#make .mk-fr.wait").forEach((el) => el.classList.remove("wait"));
  }
  function wantFrames(cut) {
    if (grab && grab.cut === cut.id) return;
    stopGrab();
    if (!cut.video_url || (navigator.connection && navigator.connection.saveData)) return;
    // A phone gets no second copy of the video: it would download the cut twice and can stall the player on iOS.
    // There the strip's frames fill in from the player itself as it plays (wireCut's timeupdate).
    if (window.matchMedia && matchMedia("(pointer: coarse)").matches) return;
    const need = beats(cut).flatMap(frameTimes).filter((t) => !frames.has(fkey(cut, t)));
    if (!need.length) return;
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto";
    const g = (grab = { cut: cut.id, v, need, i: 0, timer: null, misses: 0 });
    const next = () => {
      if (grab !== g) return;
      clearTimeout(g.timer);
      if (g.i >= need.length || g.misses >= 3) return stopGrab();
      g.timer = setTimeout(() => { g.misses++; g.i++; next() }, 5000);
      try { v.currentTime = need[g.i] } catch (e) { g.misses = 3; next() }
    };
    v.onseeked = () => { if (grab !== g) return; snap(v, fkey(cut, need[g.i])); g.misses = 0; g.i++; next() };
    v.onloadedmetadata = () => next();
    v.onerror = () => { if (grab === g) stopGrab() };
    v.src = cut.video_url;
    try { v.load() } catch (e) {}
  }

  function cutApproveHtml(p, cuts, cut) {
    const newest = cuts[0] && cuts[0].id === cut.id;
    if (!newest || p.stage === "live") return "";
    if (p.cut_approved) return `<div class="mk-cutgate done"><span><span class="mk-lbl">Approved</span><span class="mk-q">Cut ${esc(cut.version)} is approved.</span></span></div>`;
    const tap = cutTap(p);
    if (tap && tap.status !== "failed") return `<div class="mk-cutgate"><span><span class="mk-lbl">Approved</span><span class="mk-q">You approved cut ${esc(cut.version)}. The Mac records it within five minutes.</span></span></div>`;
    const sent = sentState(cuts, cut);
    if (sent && (sent.k === "sent" || sent.k === "fixing")) return "";
    const hasNotes = draftsOf(cut.id).some((d) => d.kind !== "ok");
    if (hasNotes) return "";
    return `<div class="mk-cutgate"><span><span class="mk-lbl">Your turn</span><span class="mk-q">${tap && tap.status === "failed" ? `Approval didn't go through (${esc(tap.error || "try again")}). ` : ""}Looks good as-is? Approve this cut, or leave notes on beats below.</span></span>
      <button class="mk-btn primary" id="mkApproveCut">Approve cut ${esc(cut.version)}</button></div>`;
  }

  function cutSection(p, cuts, cut) {
    return `<section class="mk-sec"><div class="mk-ver"><span>Version</span>
        ${cuts.length > 1 ? `<select id="mkVer" aria-label="Version">${cuts.map((c) => `<option value="${esc(c.id)}"${c.id === cut.id ? " selected" : ""}>${esc(c.version)}${c.updated ? " · " + esc(shortDate(c.updated)) : ""}</option>`).join("")}</select>` : `<span>${esc(cut.version)}</span>`}</div>
      ${cut.round_of ? `<p class="mk-hint" style="margin:0">Re-rendered after your notes on ${esc(cut.round_of)}${(cut.rerendered || []).length ? ": beats " + esc(cut.rerendered.join(", ")) : ""}. Only those beats changed.</p>` : ""}
      ${sentHtml(cuts, cut)}
      <div id="mkCutGateWrap">${cutApproveHtml(p, cuts, cut)}</div>
      <div class="mk-cut">
        <div class="mk-player">${cut.video_url ? `<video id="mkVid" src="${esc(cut.video_url)}" playsinline controls preload="metadata"></video>` : `<div class="mk-empty">This cut's video isn't in the media store yet.</div>`}
          <span class="mk-lbl" style="color:var(--mk-quiet)">${beats(cut).length} beats · ${mmss(cut.duration)}</span></div>
        <div class="mk-work">
          <div class="mk-film"><div class="mk-strip" id="mkStrip" role="listbox" aria-label="Beats">${stripHtml(cut)}</div></div>
          <div id="mkBeat">${panelHtml(cut)}</div>
        </div>
      </div>
      <div class="mk-sendwrap"><div class="mk-send" id="mkSendBar">${sendHtml(cut)}</div></div>
    </section>`;
  }

  const marks = (cut, b) => {
    const mine = draftsOf(cut.id).filter((d) => d.beat === b.id);
    const ok = mine.some((d) => d.kind === "ok") || (cut.beat_oks || []).includes(b.id);
    const noted = mine.some((d) => d.kind === "note") || sentFor(cut, b).some((it) => it.kind !== "ok") || beatNotes(cut, b).some((n) => n.status !== "fixed");
    return { mine, ok, noted };
  };

  function stripHtml(cut) {
    const sel = selBeat(cut), wait = !!grab && grab.cut === cut.id;
    return beats(cut).map((b) => {
      const k = marks(cut, b);
      return `<button class="mk-shot${sel && sel.id === b.id ? " sel" : ""}" role="option" aria-selected="${!!sel && sel.id === b.id}" data-shot="${esc(b.id)}" aria-label="Scene ${scNo(cut, b)}, ${secs(b)}${k.noted ? ", has a note" : k.ok ? ", good as is" : ""}">
        <span class="mk-sl"><b>${scNo(cut, b)}</b><span>${secs(b)}</span></span>
        <span class="mk-frames">${frameTimes(b).map((t) => { const key = fkey(cut, t), url = frames.get(key); return `<span class="mk-fr${!url && wait ? " wait" : ""}" data-f="${esc(key)}">${url ? `<img src="${url}" alt="">` : ""}</span>` }).join("")}
          ${k.noted ? `<span class="mk-stamp note">Note</span>` : k.ok ? `<span class="mk-stamp ok">OK</span>` : ""}</span>
      </button>`;
    }).join("");
  }

  function panelHtml(cut) {
    const b = selBeat(cut);
    if (!b) return `<div class="mk-empty">This cut has no beats listed.</div>`;
    const k = marks(cut, b), notes = beatNotes(cut, b), sent = sentFor(cut, b);
    const box = M.box && M.box.cut === cut.id && M.box.beat === b.id ? M.box : null;
    const rec = R && R.beat === b.id;
    return `<article class="mk-beat${k.noted ? " noted" : k.ok ? " ok" : ""}" data-beat="${esc(b.id)}">
      <div class="mk-bh"><span><b>SC ${scNo(cut, b)}</b> · ${mmss(b.start)}–${mmss(b.end)}${b.form ? " · " + esc(b.form) : ""}</span>${(b.changed || []).length ? `<span class="chg">changed: ${esc(b.changed.join(", "))}</span>` : ""}</div>
      <p class="mk-bt">${esc(b.text || "")}</p>
      ${notes.map((n) => `<div class="mk-note${n.status === "fixed" ? " fixed" : ""}"><span><span class="mk-lbl">${n.status === "fixed" ? "Fixed" : "Open"}</span>${esc(n.sid_said)}${n.how ? ` <span class="mk-q">(${esc(n.how)})</span>` : ""}</span></div>`).join("")}
      ${sent.map((it) => `<div class="mk-note sent"><span><span class="mk-lbl">Sent</span>${it.kind === "ok" ? "Good as is" : esc(it.said || "voice note")}</span></div>`).join("")}
      ${k.mine.map((d) => `<div class="mk-note"><span>${d.kind === "ok" ? "Good as is" : esc(d.said || (blobs.has(d.key) ? `Voice note${d.secs ? ", " + d.secs + " s" : ""} (the Mac writes it out)` : "Voice note lost when the app reloaded: speak it again"))}</span><button data-drop="${esc(d.key)}" aria-label="Remove this note">×</button></div>`).join("")}
      <div class="mk-acts">
        <button class="mk-btn" data-play="${esc(b.id)}" aria-label="Play this beat">▶ Play</button>
        <button class="mk-btn mk-hold${rec ? " rec" : ""}" data-hold="${esc(b.id)}" aria-label="Speak a note on this beat">${rec ? "■ Stop" : SPEAK}</button>
        <button class="mk-btn${k.ok ? " good" : ""}" data-ok="${esc(b.id)}" aria-pressed="${k.ok}" aria-label="Good as is">✓ Good</button>
        <button class="mk-btn" data-type="${esc(b.id)}" aria-label="Type a note">✎ Note</button>
      </div>
      ${box ? `<div class="mk-notebox"><textarea id="mkNote" aria-label="Your note on scene ${scNo(cut, b)}">${esc(box.text)}</textarea><div class="mk-acts"><button class="mk-btn primary" data-add>Add note</button><button class="mk-btn" data-cancel>Cancel</button></div></div>` : ""}
    </article>`;
  }

  // ---------- where the notes the creator sent on this cut are now. Four states, the first that is true:
  //   a cutnotes document is still in the app      -> sent, waiting for the Mac to pick it up
  //   the cut's filed notes are open               -> the Mac has them and is fixing those beats
  //   this phone sent some and the app has no word -> picked up (the Mac deleted the document; its next sync says more)
  //   a later version answers this one             -> fixed, with a way to open it
  const loadSentLog = () => { try { return JSON.parse(keep("studio.make.sentlog") || "{}") || {} } catch (e) { return {} } };
  function logSent(cutId, at, notes, beats) {
    const log = loadSentLog(), old = Date.now() - 3 * 864e5;
    Object.keys(log).forEach((k) => { if (!(Date.parse(log[k].at) > old)) delete log[k] });
    log[cutId] = { at, notes, beats };
    keep("studio.make.sentlog", JSON.stringify(log));
  }
  const clock = (t) => { const d = new Date(t); if (isNaN(d)) return ""; const hm = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); return d.toDateString() === new Date().toDateString() ? hm : `${shortDate(t)}, ${hm}` };
  const nNotes = (n, nb) => `${n} note${n === 1 ? "" : "s"}${nb ? ` on ${nb} beat${nb === 1 ? "" : "s"}` : ""}`;
  function sentState(cuts, cut) {
    const docs = M.sent.filter((d) => d.cut === cut.id);
    if (docs.length) {
      const items = docs.flatMap((d) => d.items || []), notes = items.filter((i) => i.kind !== "ok");
      const at = docs.map((d) => d.sent_at).filter(Boolean).sort().pop();
      return { k: "sent", at, what: notes.length ? nNotes(notes.length, new Set(notes.map((i) => i.beat)).size) : `${items.length} approved` };
    }
    const open = (cut.notes || []).filter((n) => n.version === cut.version && n.status === "open");
    if (open.length) return { k: "fixing", what: nNotes(open.length, new Set(open.map((n) => n.beat).filter(Boolean)).size) };
    const next = cuts.find((c) => c.round_of === cut.version);
    if (next) return { k: "fixed", next };
    const mine = loadSentLog()[cut.id];
    if (mine && Date.now() - Date.parse(mine.at) < 864e5) return { k: "taken", at: mine.at, what: mine.notes ? nNotes(mine.notes, mine.beats) : "" };
    return null;
  }
  function sentHtml(cuts, cut) {
    const s = sentState(cuts, cut), dot = `<i class="mk-dot"></i>`;
    let h = "", done = false;
    if (!s) h = "";
    else if (s.k === "sent") h = `${dot}<b>Sent${s.at ? " " + esc(clock(s.at)) : ""}</b><span>${esc(s.what)} · waiting for the Mac (checks hourly)</span>`;
    else if (s.k === "fixing") h = `${dot}<b>Being fixed</b><span>${esc(s.what)} · you get a ping when the new cut is up</span>`;
    else if (s.k === "taken") h = `${dot}<b>Sent ${esc(clock(s.at))}</b><span>${s.what ? esc(s.what) + " · " : ""}picked up by the Mac</span>`;
    else { done = true; h = `${dot}<b>Fixed in ${esc(s.next.version)}</b><button data-ver="${esc(s.next.id)}">Open ${esc(s.next.version)}</button>` }
    return `<div class="mk-sent${done ? " done" : ""}" id="mkSent" role="status">${h}</div>`;
  }

  function sendHtml(cut) {
    const drafts = draftsOf(cut.id), nDraft = drafts.length, nb = new Set(drafts.map((d) => d.beat)).size;
    return `<span class="mk-lbl" style="color:var(--mk-quiet)">${nDraft ? `${nDraft} note${nDraft === 1 ? "" : "s"} · ${nb} beat${nb === 1 ? "" : "s"}` : "No notes yet"}</span>
        <button class="mk-btn primary" id="mkSend"${nDraft ? "" : " disabled"}>Send notes</button>`;
  }

  // Keep a strip card in view without moving the page (scrollIntoView would scroll the page under the player).
  function showShot(id, smooth) {
    const strip = $("mkStrip"), el = strip && strip.querySelector(`[data-shot="${CSS.escape(id)}"]`);
    if (!el) return;
    const left = el.offsetLeft - strip.offsetLeft - (strip.clientWidth - el.offsetWidth) / 2;
    try { strip.scrollTo({ left: Math.max(0, left), behavior: smooth ? "smooth" : "auto" }) } catch (e) { strip.scrollLeft = Math.max(0, left) }
  }

  let stopAt = null;
  // The player is wired once per page; the strip, the beat and the send bar are rewired every time they redraw.
  function wireCut(p, cut) {
    const v = $("mkVid");
    const sel = $("mkVer");
    if (sel) sel.onchange = () => { M.cut[p.id] = sel.value; M.box = null; render() };
    const sent = $("mkSent");
    if (sent) sent.onclick = (e) => { const go = e.target.closest("[data-ver]"); if (go) { M.cut[p.id] = go.dataset.ver; M.box = null; render() } };
    if (v) {
      v.ontimeupdate = () => {
        if (stopAt != null && v.currentTime >= stopAt) { v.pause(); stopAt = null }
        const b = beatAt(cut, v.currentTime);
        document.querySelectorAll("#make .mk-shot").forEach((el) => el.classList.toggle("on", !!b && el.dataset.shot === b.id));
        if (!b) return;
        // a frame the silent copy has not reached yet is taken from the player as it passes
        frameTimes(b).forEach((t) => { if (Math.abs(v.currentTime - t) < 0.3) snap(v, fkey(cut, t)) });
        // while it plays, the beat under the playhead is the selected one, unless the creator is writing or speaking a note
        if (!v.paused && M.sel[cut.id] !== b.id && !M.box && !R) { M.sel[cut.id] = b.id; drawBeats(p, cut); showShot(b.id, true) }
      };
      // Anything that changed while the video played (the Mac's sync) is drawn once it stops.
      v.onpause = v.onended = () => { if (pending) render() };
    }
    wireBeats(p, cut);
    wantFrames(cut);
    const first = selBeat(cut);
    if (first) showShot(first.id, false);
  }

  // Redraw only the strip, the selected beat and the send bar: the video keeps playing where it is.
  function drawBeats(p, cut) {
    const strip = $("mkStrip"), panel = $("mkBeat"), bar = $("mkSendBar");
    if (!strip || !panel || !bar) return false;
    const y = scrollY, x = strip.scrollLeft;
    const ta = $("mkNote"), focused = !!ta && document.activeElement === ta, caret = ta ? [ta.selectionStart, ta.selectionEnd] : null;
    if (ta && M.box) M.box.text = ta.value;
    strip.innerHTML = stripHtml(cut);
    panel.innerHTML = panelHtml(cut);
    bar.innerHTML = sendHtml(cut);
    const sentEl = $("mkSent");
    if (sentEl) { const t = document.createElement("div"); t.innerHTML = sentHtml((p.cuts || []).map((id) => M.cuts[id]).filter(Boolean), cut); sentEl.className = t.firstChild.className; sentEl.innerHTML = t.firstChild.innerHTML }
    const cg = $("mkCutGateWrap");
    if (cg) cg.innerHTML = cutApproveHtml(p, (p.cuts || []).map((id) => M.cuts[id]).filter(Boolean), cut);
    strip.scrollLeft = x;
    const cur = selBeat(cut), card = cur && strip.querySelector(`[data-shot="${CSS.escape(cur.id)}"]`);
    if (card) { const l = card.offsetLeft - strip.offsetLeft; if (l < x || l + card.offsetWidth > x + strip.clientWidth) showShot(cur.id, false) } // the selected beat never sits off the strip
    wireBeats(p, cut);
    const ta2 = $("mkNote");
    if (ta2 && focused) { ta2.focus({ preventScroll: true }); try { ta2.setSelectionRange(caret[0], caret[1]) } catch (e) {} }
    if (R) { const el = panel.querySelector(`[data-hold="${CSS.escape(R.beat)}"]`); if (el) { R.el = el; if (R.show) R.show() } }
    if (Math.abs(scrollY - y) > 2) scrollTo(0, y);
    const v = $("mkVid"), b = v && beatAt(cut, v.currentTime);
    if (b) strip.querySelectorAll(".mk-shot").forEach((el) => el.classList.toggle("on", el.dataset.shot === b.id));
    return true;
  }

  function wireBeats(p, cut) {
    const v = $("mkVid");
    const beat = (id) => beats(cut).find((b) => b.id === id);
    const changed = () => { saveDrafts(); drawBeats(p, cut) };
    document.querySelectorAll("#make [data-shot]").forEach((el) => (el.onclick = () => {
      const b = beat(el.dataset.shot); if (!b) return;
      if (R && R.beat !== b.id) stopSpeaking();
      const ta = $("mkNote");
      if (M.box && ta && !ta.value.trim()) M.box = null; // an empty note box closes; one with words waits on its beat
      M.sel[cut.id] = b.id;
      if (v && (v.currentTime < b.start || v.currentTime >= b.end)) { stopAt = null; try { v.currentTime = b.start + 0.01 } catch (e) {} }
      drawBeats(p, cut); showShot(b.id, true);
    }));
    document.querySelectorAll("#make [data-play]").forEach((el) => (el.onclick = () => {
      const b = beat(el.dataset.play);
      if (!v || !b) return;
      v.currentTime = b.start; stopAt = b.end;
      v.play().catch(() => toast("Tap play on the video once, then the beat buttons work."));
    }));
    document.querySelectorAll("#make [data-ok]").forEach((el) => (el.onclick = () => {
      const b = beat(el.dataset.ok); if (!b) return;
      const list = draftsOf(cut.id), i = list.findIndex((d) => d.beat === b.id && d.kind === "ok");
      if (i >= 0) list.splice(i, 1); else list.push({ key: `ok-${b.id}-${Date.now()}`, beat: b.id, kind: "ok" });
      changed();
    }));
    document.querySelectorAll("#make [data-type]").forEach((el) => (el.onclick = () => {
      const b = beat(el.dataset.type); if (!b) return;
      if (v && !v.paused) v.pause();
      if (!(M.box && M.box.cut === cut.id && M.box.beat === b.id)) M.box = { cut: cut.id, beat: b.id, text: "" };
      drawBeats(p, cut);
      const ta = $("mkNote"); if (ta) ta.focus();
    }));
    const ta = $("mkNote");
    if (ta) {
      ta.oninput = () => { if (M.box) M.box.text = ta.value };
      const add = document.querySelector("#make [data-add]"), cancel = document.querySelector("#make [data-cancel]");
      const close = () => { ta.blur(); M.box = null };
      if (add) add.onclick = () => { const said = ta.value.trim(), b = selBeat(cut); if (!said || !b) return ta.focus(); close(); draftsOf(cut.id).push({ key: `n-${b.id}-${Date.now()}`, beat: b.id, kind: "note", said, heard: "typed" }); changed(); if (pending) render() };
      if (cancel) cancel.onclick = () => { close(); drawBeats(p, cut); if (pending) render() };
    }
    document.querySelectorAll("#make [data-drop]").forEach((el) => (el.onclick = () => {
      const list = draftsOf(cut.id), i = list.findIndex((d) => d.key === el.dataset.drop);
      if (i >= 0) { blobs.delete(list[i].key); list.splice(i, 1); changed() }
    }));
    document.querySelectorAll("#make [data-hold]").forEach((el) => (el.onclick = () => speak(el, p, cut, beat(el.dataset.hold))));
    const send = $("mkSend");
    if (send) send.onclick = () => sendNotes(p, cut, send);
    const okCut = $("mkApproveCut");
    if (okCut) okCut.onclick = () => {
      if (okCut.dataset.sure) return sendGate(p, "approve", "", okCut, "rough_cut", { version: cut.version });
      okCut.dataset.sure = "1"; okCut.textContent = "Tap again to approve";
      setTimeout(() => { if (okCut.isConnected) { delete okCut.dataset.sure; okCut.textContent = `Approve cut ${cut.version}` } }, 4000);
    };
  }

  // Speak a note: tap to start, tap again to stop. (Hold-to-talk broke on the iPhone: the microphone prompt and the
  // smallest thumb movement cancel a held press.) The audio goes up with the note; the Mac transcribes it. The phone
  // also transcribes where the browser can, but not on iOS, where speech recognition fights the recorder for the mic.
  const SPEAK = "● Speak";
  const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let R = null; // the recording in progress: { el, beat, rec, stream, chunks, recog, said, t0, tick, show }
  async function speak(el, p, cut, b) {
    if (!b) return;
    if (R) { const same = R.beat === b.id; stopSpeaking(); if (same) return }
    const v = $("mkVid"); if (v && !v.paused) v.pause();
    const r = R = { el, beat: b.id, cut, p, chunks: [], said: "", t0: 0 };
    el.classList.add("rec"); el.textContent = "Starting the mic…";
    try {
      r.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      R = null; el.classList.remove("rec"); el.textContent = SPEAK;
      return toast("Studio can't use the microphone. Allow it when the iPhone asks, or type the note with Note.");
    }
    if (R !== r) { r.stream.getTracks().forEach((t) => t.stop()); return } // stopped while the prompt was up
    const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
    try {
      r.rec = new MediaRecorder(r.stream, type ? { mimeType: type } : undefined);
      r.rec.ondataavailable = (ev) => ev.data && ev.data.size && r.chunks.push(ev.data);
      r.rec.start();
    } catch (err) {
      r.stream.getTracks().forEach((t) => t.stop()); R = null; r.el.classList.remove("rec"); r.el.textContent = SPEAK;
      return toast("This browser can't record audio. Type the note with Note.");
    }
    const SR = !IOS && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (SR) {
      try {
        r.recog = new SR(); r.recog.lang = "en-US"; r.recog.interimResults = true; r.recog.continuous = true;
        r.recog.onresult = (ev) => { r.said = [...ev.results].map((x) => x[0].transcript).join(" ").trim() };
        r.recog.start();
      } catch (err) { r.recog = null }
    }
    r.t0 = Date.now();
    r.show = () => { const s = Math.floor((Date.now() - r.t0) / 1000); r.el.classList.add("rec"); r.el.textContent = `■ Stop · 0:${String(s).padStart(2, "0")}` };
    r.show(); r.tick = setInterval(r.show, 500);
  }
  function stopSpeaking() {
    const r = R; R = null;
    if (!r) return;
    clearInterval(r.tick);
    r.el.classList.remove("rec"); r.el.textContent = SPEAK;
    try { r.recog && r.recog.stop() } catch (err) {}
    if (!r.rec) return;
    const secs = (Date.now() - r.t0) / 1000;
    r.rec.onstop = () => {
      r.stream.getTracks().forEach((t) => t.stop());
      if (secs < 0.6) { toast("That was too short to hear. Tap Speak, say the note, then tap Stop."); return render() }
      const blob = new Blob(r.chunks, { type: (r.rec.mimeType || "audio/webm").split(";")[0] });
      // Speech recognition hands over its last words a moment after stop.
      setTimeout(() => {
        const key = `v-${r.beat}-${Date.now()}`;
        blobs.set(key, blob);
        draftsOf(r.cut.id).push({ key, beat: r.beat, kind: "note", said: r.said, heard: r.said ? "phone" : "none", secs: Math.round(secs * 10) / 10 });
        saveDrafts(); render();
      }, r.recog ? 600 : 0);
    };
    r.rec.stop();
  }


  async function sha256(blob) {
    const d = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }
  const EXT = { "audio/mp4": "m4a", "audio/webm": "webm", "audio/ogg": "ogg", "audio/wav": "wav", "video/mp4": "mp4", "video/webm": "webm" };

  async function sendNotes(p, cut, btn) {
    const drafts = draftsOf(cut.id).slice();
    if (!drafts.length || !M.db) return;
    btn.disabled = true; toast("Sending your notes…");
    try {
      const items = [];
      for (const d of drafts) {
        const b = (cut.beats || []).find((x) => x.id === d.beat) || {};
        let audio = null;
        const blob = blobs.get(d.key);
        if (blob && blob.size) {
          const name = `${await sha256(blob)}.${EXT[blob.type] || "webm"}`;
          const res = await fetch(`/api/make/voice/${name}`, { method: "PUT", body: blob, credentials: "same-origin", headers: { "Content-Type": blob.type || "application/octet-stream" } });
          if (!res.ok) throw new Error(`voice note upload: HTTP ${res.status}`);
          audio = (await res.json()).url;
        }
        if (d.kind === "note" && !d.said && !audio) continue; // a lost voice note with no words
        items.push({ beat: d.beat, beat_n: b.n || null, t: b.start ?? null, t_end: b.end ?? null, kind: d.kind, said: d.said || "", heard: d.heard || null, audio, secs: d.secs || null });
      }
      if (!items.length) throw new Error("nothing to send");
      const id = `${cut.id}--${Date.now()}`.replace(/[^A-Za-z0-9_\-.~:@+]/g, "-").slice(0, 200);
      await M.db.collection("cutnotes").doc(id).set({ cut: cut.id, project: cut.project || p.id, version: cut.version, sent_at: new Date().toISOString(), items });
      drafts.forEach((d) => blobs.delete(d.key));
      M.drafts[cut.id] = []; saveDrafts();
      const nb = new Set(items.filter((i) => i.kind === "note").map((i) => i.beat)).size;
      logSent(cut.id, new Date().toISOString(), items.filter((i) => i.kind === "note").length, nb);
      toast(`Sent. An editing session picks them up within the hour and re-renders only the ${nb} noted beat${nb === 1 ? "" : "s"}; you get a ping when the new cut is up.`);
      render();
    } catch (e) {
      btn.disabled = false;
      toast(`Not sent: ${e && e.message || "the database didn't answer"}. Your notes are still here; try again.`);
    }
  }

  // ---------- render
  // A full redraw rebuilds the video (back to 0:00), so it happens only when a different item or cut is shown or the
  // Mac sent a new version of the item while the video is stopped. the creator's own taps redraw just the beats.
  let pending = false;
  function render() {
    const root = $("mk-root");
    if (!root) return;
    const sec = $("make");
    if (sec && sec.hidden) { root.dataset.sig = ""; return }
    pending = false;
    const cnt = $("cMake");
    if (cnt) cnt.textContent = M.make.filter((p) => p.stage !== "live").length || "";
    const p = M.open && M.make.find((x) => x.id === M.open);
    const head = sec && sec.querySelector(":scope > .view-head");
    if (head) head.hidden = !!p;
    const vh = document.querySelector(".mk-viewhead"); // the new app's large "Make" title: the item page has its own
    if (vh) vh.hidden = !!p;
    if (!p) { root.dataset.sig = ""; stopGrab(); return renderList(root) }
    const cuts = (p.cuts || []).map((id) => M.cuts[id]).filter(Boolean);
    const cut = (M.cut[p.id] && M.cuts[M.cut[p.id]]) || cuts[0] || null;
    const sig = JSON.stringify([p.id, cut && cut.id, (p.cuts || []).length, cuts.length, itabOf(p, cut), p.stage]);
    const same = root.dataset.sig === sig;
    const v = $("mkVid"), a = $("mkRead");
    const playing = (v && !v.paused) || (a && !a.paused);
    const newer = same && root.dataset.asof !== String(p.as_of || "");
    const busy = playing || R || document.querySelector("#make textarea");
    if (same && cut && (!newer || busy) && drawBeats(p, cut)) { if (newer) pending = true; return }
    if (same && !cut && playing) { pending = true; return }
    root.dataset.sig = sig; root.dataset.asof = String(p.as_of || "");
    renderItem(root, p);
  }

  window.StudioMake = { render, openItem, closeItem, isParked, _state: M, _gateHtml: gateHtml, _ensureFeatures: ensureFeatures };
  document.addEventListener("click", (e) => { const t = e.target.closest && e.target.closest('[data-t="make"]'); if (t) setTimeout(render, 0) });
  start();
  render();
})();
