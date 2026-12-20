// Approvals (#40) in the new shell. Same taps and documents as the classic page:
//   - "Approve these posts" for this week and next (one tap = one slate approval for every dated post that week),
//   - the monthly "Still OK?" card for each standing decision-type approval (keep or withdraw),
//   - a queued post the cloud run couldn't take as the creator's send-it (postqueue status needs_confirm): copy the one-word
//     confirm and open Claude.
// Every tap goes through window.studio.approve (POST /api/approvals); meta/approvals is the Mac's ledger summary.
import { list, doc, esc, iso, fmtDate, toast, rerender } from "../app.js";

const taps = {}; // what the creator tapped this session, until the ledger catches up
const mondayOf = (d) => { const m = new Date(d); m.setHours(12, 0, 0, 0); m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); return iso(m); };
const weekPosts = (wk) => { const end = new Date(wk + "T12:00:00"); end.setDate(end.getDate() + 7);
  return list("pieces").filter((p) => p.post_spec && p.date && p.time && p.status !== "posted" && p.date >= wk && p.date < iso(end)); };
const live = () => (doc("meta", "approvals")?.entries || []).filter((e) => !e.ended && !taps[e.id]);
const weekApproval = (wk) => live().filter((e) => e.scope_type === "slate" && e.scope_id === "week-" + wk).pop() || taps["week-" + wk] || null;
const nItems = (ok) => ok.items_count ?? (ok.items || []).length;

/** Weeks (this and next) that have dated posts, with their approval if any. */
export function weeks(from = new Date()) {
  const next = new Date(from); next.setDate(next.getDate() + 7);
  return [mondayOf(from), mondayOf(next)].map((wk, i) => ({ wk, label: i === 0 ? "This week" : "Next week", posts: weekPosts(wk), ok: weekApproval(wk) })).filter((w) => w.posts.length);
}
export const stillOkDue = () => live().filter((e) => e.scope_type === "decision_type" && Date.now() - new Date(e.last_confirmed || e.created) > 30 * 864e5);
export const needsConfirm = () => list("postqueue").filter((q) => q.status === "needs_confirm");

export async function approveWeek(wk) {
  if (!window.studio?.approve) throw new Error("this Studio can't record your approval");
  const r = await window.studio.approve({ action: "slate", week: wk });
  taps["week-" + wk] = r.entry;
  rerender();
  return `${r.entry?.replaces?.length ? "Updated: this replaces your earlier approval. " : "Approved "}${r.entry?.items?.length ?? ""} posts, each goes out once at its time. Anything added or changed after this needs a new tap.`.replace("  ", " ");
}
export async function markApproval(action, id) {
  if (!window.studio?.approve) throw new Error("this Studio can't record your approval");
  await window.studio.approve({ action, id });
  taps[id] = action;
  rerender();
}
export async function confirmInClaude(q) {
  try { await navigator.clipboard.writeText(q.confirm || "yes"); } catch {}
  window.open("https://claude.ai/code", "_blank", "noopener");
}

/** Inbox cards: weeks not approved yet, still-OK checks, posts waiting for a one-word confirm. */
export function approvalCards() {
  const pieces = list("pieces");
  const out = weeks().filter((w) => !w.ok).map((w) => ({
    id: "week:" + w.wk, kind: "ask", title: `Approve ${w.label.toLowerCase()}'s ${w.posts.length === 1 ? "post" : w.posts.length + " posts"}`,
    what: `From ${fmtDate(w.wk)} · each goes out at its time`, detail: [...new Set(w.posts.map((p) => p.label || p.title))].slice(0, 3).join(" · "),
    main: { label: "Approve these posts", run: () => approveWeek(w.wk), done: "Approved. Each goes out at its time." },
    others: [{ label: "See them", run: () => location.assign(`#/calendar?d=${w.wk}`) }],
  }));
  stillOkDue().forEach((e) => out.push({
    id: "ok:" + e.id, kind: "ask", title: `Still OK: ${e.scope_id}?`, what: "A standing approval, checked monthly", detail: e.words ? `You said “${e.words}”` : "",
    main: { label: "Still OK", run: () => markApproval("confirm", e.id), done: "Kept." },
    others: [{ label: "Withdraw", run: () => markApproval("revoke", e.id), done: "Withdrawn. The agent asks again next time." }],
  }));
  needsConfirm().forEach((q) => {
    const p = pieces.find((x) => x.id === q.piece) || {};
    out.push({
      id: "confirm:" + q.piece, kind: "broken", title: p.label || p.title || q.piece, what: "Needs a one-word confirm before it posts",
      detail: `${q.error || "The cloud run couldn't take this tap as your send-it."} Reply in Claude with: ${q.confirm || "yes"}`,
      main: { label: "Copy and open Claude", run: () => confirmInClaude(q) },
    });
  });
  return out;
}

/** The Calendar's approvals bar for the week on screen (and the still-OK card). */
export function approvalsBar(wk) {
  const w = weeks(new Date(wk + "T12:00:00")).find((x) => x.wk === wk);
  const rows = [];
  if (w) rows.push(`<div class="row"><span class="main"><span class="t">${w.posts.length} post${w.posts.length === 1 ? "" : "s"} dated this week</span>
    <span class="s" style="white-space:normal">${w.ok ? `Approved${w.ok.created ? " " + esc(fmtDate(iso(new Date(w.ok.created)))) : ""}: ${nItems(w.ok)} post${nItems(w.ok) === 1 ? "" : "s"}` : "Not approved yet, so none post on their own"}</span></span>
    <button class="btn${w.ok ? "" : " primary"}" data-approve-week="${esc(wk)}" style="flex:none">${w.ok ? "Update approval" : "Approve"}</button></div>`);
  stillOkDue().forEach((e) => rows.push(`<div class="row" style="flex-wrap:wrap"><span class="main" style="flex-basis:100%"><span class="t">Still OK: ${esc(e.scope_id)}?</span>${e.words ? `<span class="s" style="white-space:normal">You said “${esc(e.words)}”</span>` : ""}</span>
    <span class="hstack"><button class="btn" data-keep="${esc(e.id)}">Still OK</button><button class="btn plain" data-withdraw="${esc(e.id)}">Withdraw</button></span></div>`));
  return rows.length ? `<div class="group" style="margin:0 0 var(--s5)">${rows.join("")}</div>` : "";
}
export function wireApprovals(root) {
  const run = async (b, fn, done) => { b.disabled = true; try { const t = await fn(); toast(t || done); } catch (e) { b.disabled = false; toast(`Not saved: ${e?.message || "Studio didn't answer"}. Nothing will post; try again.`, 5000); } };
  root.querySelectorAll("[data-approve-week]").forEach((b) => b.onclick = () => run(b, () => approveWeek(b.dataset.approveWeek)));
  root.querySelectorAll("[data-keep]").forEach((b) => b.onclick = () => run(b, () => markApproval("confirm", b.dataset.keep), "Kept."));
  root.querySelectorAll("[data-withdraw]").forEach((b) => b.onclick = () => run(b, () => markApproval("revoke", b.dataset.withdraw), "Withdrawn. The agent asks again next time."));
}
