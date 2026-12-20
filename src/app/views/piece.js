// One post (a piece) or one post going out on several platforms (a group), in a bottom sheet:
// its picture, caption and numbers, and the creator's actions on it: Post now / Schedule (his send-it, queued for the Mac's
// hourly check). Whether a post went live is found on the platform by the Mac (detect_posts.py), never asked.
import { $, $$, S, list, doc, esc, num, plat, platName, firstImg, fmtDate, fmtTime, safeId, openSheet, closeSheet, save, attempt, icon } from "../app.js";

export const STATUS = { posted: ["Live", "good"], scheduled: ["Scheduled", "signal"], planned: ["Planned", ""], ready: ["Ready to post", "good"], approved: ["Approved", "good"], draft: ["Draft", ""], "in-production": ["Being made", ""], checking: ["Not found yet", ""] };
export const statusPill = (s) => `<span class="pill ${(STATUS[s] || [])[1] || ""}">${esc((STATUS[s] || [s])[0])}</span>`;
export const markOf = (p) => doc("posted", safeId(p.id)) || list("posted").find((m) => m.piece === p.id) || null;
export const queuedOf = (p) => doc("postqueue", safeId(p.id)) || list("postqueue").find((m) => m.piece === p.id) || null;
export const isVertical = (p) => ["instagram", "tiktok", "youtube-shorts"].includes(p.platform) || p.format === "short";
export const groupKey = (p) => [p.project, p.label || p.title, p.date || ""].join("|");
export function groupPieces(arr) {
  const out = new Map();
  arr.forEach((p) => { const k = groupKey(p); out.has(k) ? out.get(k).push(p) : out.set(k, [p]); });
  return [...out.values()];
}

function sendBox(p) {
  if (p.status === "posted") return "";
  if (!p.post_spec) return ["ready", "approved"].includes(p.status) ? `<div class="group"><div class="row"><span class="main"><span class="t">Can't post this one from here yet</span><span class="s" style="white-space:normal">${esc(p.post_block ? "Because " + p.post_block + "." : "Its post files aren't set up for the app yet.")} Ask your agent to set it up.</span></span></div></div>` : "";
  const q = queuedOf(p);
  if (q && q.status === "needs_confirm") return `<div class="stack"><div class="group"><div class="row"><span class="main"><span class="t">Needs a one-word confirm</span><span class="s" style="white-space:normal">${esc(q.error || "The cloud run couldn't take this tap as your send-it.")} Reply in Claude with the line below; nothing posts until you do.</span></span></div>
    <div class="row"><code style="font:600 15px/20px ui-monospace, SF Mono, monospace;white-space:pre-wrap;overflow-wrap:anywhere">${esc(q.confirm || "yes")}</code></div></div>
    <button class="btn primary wide" data-confirm>Copy and open Claude</button></div>`;
  if (q) return `<div class="group"><div class="row"><span class="main"><span class="t">${q.at && new Date(q.at) > new Date() ? "Scheduled for " + esc(new Date(q.at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) : "Posting at the next check, within the hour"}</span><span class="s">Goes out through your connected ${esc(platName(p.platform))} account</span></span></div></div>`;
  const ai = p.post_spec.platform === "tiktok" ? `<label class="row" style="gap:12px"><input type="checkbox" data-ai checked style="width:22px;height:22px;accent-color:var(--signal)"><span class="main"><span class="t">Label as AI-generated</span><span class="s">TikTok asks; your twin and voice clone count</span></span></label>` : "";
  return `<div class="stack"><span class="label">Post it from here</span>${ai ? `<div class="group">${ai}</div>` : ""}
    <button class="btn primary wide" data-send="now">${icon("send")}Post now</button>
    <div class="hstack" style="flex-wrap:nowrap"><input class="field" type="datetime-local" data-when aria-label="Post at" style="flex:1;min-width:0"><button class="btn" data-send="later">Schedule</button></div></div>`;
}
// What the Mac knows about a post whose time has passed and that it hasn't found live yet (detect_posts.py). Read-only:
// the creator is never asked whether he posted it (2026-11-23).
const CHECK = { not_found: "Not found on {p} yet", ambiguous: "More than one {p} post could be this one", not_posted: "Not on {p}" };
function checkBox(p) {
  if (p.status === "posted" || !p.check) return "";
  const m = markOf(p);
  const t = (CHECK[p.check.state] || "Checking {p}").replace("{p}", platName(p.platform));
  return `<div class="group"><div class="row"><span class="main"><span class="t">${m?.kind === "posted" ? "You marked this posted" : esc(t)}</span><span class="s" style="white-space:normal">${esc(p.check.why || "The daily check looks for it on the profile and records it when it's there.")}</span></span></div></div>`;
}

/** Post now / Schedule: one tap = one approval entry scoped to exactly this post, plus the queued post it covers (#40). */
export async function queuePost(p, when, at) {
  if (!window.studio?.approve) throw new Error("this Studio can't record your approval");
  const t = when === "now" ? new Date() : new Date(at.when);
  const tiktok = p.post_spec?.platform === "tiktok";
  const r = await window.studio.approve({ action: "post", piece: p.id, when, at: t.toISOString(), ...(tiktok ? { ai_generated: at?.ai === false ? "no" : "yes" } : {}) });
  (S.col.postqueue = S.col.postqueue || {})[safeId(p.id)] = r.postqueue || { piece: p.id, at: t.toISOString() };
  return r;
}

function preview(p) {
  const slides = (p.slides || []).filter((s) => s.url);
  if (slides.length > 1) return `<div class="media slides" style="display:flex;overflow-x:auto;scroll-snap-type:x mandatory;gap:8px;background:none">${slides.map((s) => `<img src="${esc(s.url)}" alt="" style="flex:none;width:85%;scroll-snap-align:center;border-radius:14px">`).join("")}</div><span class="label" style="font-weight:400">${slides.length} slides, swipe</span>`;
  const img = firstImg(p);
  return img ? `<div class="media${isVertical(p) ? " v" : ""}${p.media?.aspect === "free" ? " free" : ""}"><img src="${esc(img)}" alt=""></div>${pictureNote(p)}` : "";
}
// A post's picture, and whether it goes out with it: one made for the post but not named in its plan stays behind.
function pictureNote(p) {
  if (p.status === "posted") return "";
  if (p.picture_unattached) return `<span class="label" style="font-weight:400">This picture was made for the post but isn't attached to it: as set up, it goes out as text only. Ask your agent to attach it.</span>`;
  return p.post_spec?.images?.length ? `<span class="label" style="font-weight:400">Goes out with this picture</span>` : "";
}

export function openPiece(id) {
  const p = list("pieces").find((x) => x.id === id);
  if (!p) return;
  const proj = doc("projects", safeId(p.project)) || list("projects").find((x) => x.id === p.project);
  const m = p.metrics || {};
  const nums = ["views", "likes", "comments", "shares", "saves", "reach"].filter((k) => m[k] != null).map((k) => `${num(m[k])} ${k}`).join(" · ");
  const when = p.date ? fmtDate(p.date, { weekday: "short", month: "short", day: "numeric" }) + (p.time ? " · " + fmtTime(p.time) : "") : "Not dated";
  const body = () => `${preview(p)}
    <div class="hstack">${statusPill(markOf(p)?.kind === "posted" ? "posted" : p.check && p.status !== "posted" ? "checking" : p.status)}<span class="pill">${plat(p.platform)}</span></div>
    ${sendBox(p)}${checkBox(p)}
    ${p.caption ? `<div class="stack"><div class="hstack" style="justify-content:space-between"><span class="label">Caption</span><button class="btn plain" data-copy>Copy</button></div><p class="cap">${esc(p.caption)}</p>${p.caption.length > 600 ? `<button class="btn plain" data-more style="justify-self:start;padding:0">Show all</button>` : ""}</div>` : ""}
    <dl class="facts"><dt>When</dt><dd>${esc(when)}</dd><dt>Account</dt><dd>${esc(p.account || "–")}</dd><dt>From</dt><dd>${esc(proj?.title || (String(p.project).startsWith("POST-") ? "A post of its own, not cut from a video" : p.project))}</dd>
      ${nums ? `<dt>Numbers</dt><dd>${esc(nums)}</dd>` : ""}
      ${/^https?:\/\//.test(p.url || "") ? `<dt>Live post</dt><dd><a href="${esc(p.url)}" target="_blank" rel="noopener">Open on ${esc(platName(p.platform))}</a></dd>` : ""}</dl>`;
  const wire = (sh) => {
    $$("[data-send]", sh).forEach((b) => b.onclick = async () => {
      const when = b.dataset.send, v = $("[data-when]", sh)?.value;
      if (when === "later" && !v) { $("[data-when]", sh).focus(); return; }
      b.disabled = true;
      const ok = await attempt(when === "now" ? "Approved and queued. It posts at the next check, within the hour." : "Approved and scheduled.", () => queuePost(p, when, { when: v, ai: $("[data-ai]", sh)?.checked }));
      b.disabled = false;
      if (ok) refresh(sh);
    });
    $("[data-confirm]", sh)?.addEventListener("click", async () => { const q = queuedOf(p) || {}; try { await navigator.clipboard.writeText(q.confirm || "yes"); } catch {} window.open("https://claude.ai/code", "_blank", "noopener"); });
    $("[data-copy]", sh)?.addEventListener("click", async (e) => { try { await navigator.clipboard.writeText(p.caption); e.target.textContent = "Copied"; } catch { e.target.textContent = "Select and copy"; } });
    $("[data-more]", sh)?.addEventListener("click", (e) => { $(".cap", sh).classList.add("open"); e.target.remove(); });
  };
  const refresh = (sh) => { $(".scroll", sh).innerHTML = body(); wire(sh); };
  openSheet({ title: p.label || p.title, sub: p.label ? esc(p.title) : "", body: body(), mount: wire });
}

/** Several platforms of one post: pick one. */
export function openGroup(g) {
  if (g.length === 1) return openPiece(g[0].id);
  const p = g[0];
  const same = g.every((x) => (x.label || x.title) === (p.label || p.title));
  openSheet({
    title: same ? p.label || p.title : p.title,
    sub: `${g.length} platforms`,
    body: `${firstImg(p) ? `<div class="media${isVertical(p) ? " v" : ""}" style="max-width:${p.media?.aspect === "free" ? 320 : 200}px;margin:0 auto"><img src="${esc(firstImg(p))}" alt=""></div>` : ""}
      <div class="group">${g.map((x) => `<button class="row tap" data-piece="${esc(x.id)}"><span class="main"><span class="t">${plat(x.platform)}</span><span class="s">${esc((STATUS[markOf(x)?.kind === "posted" ? "posted" : x.status] || [x.status])[0])}${x.time ? " · " + esc(fmtTime(x.time)) : ""}</span></span>${icon("chevR", "chev")}</button>`).join("")}</div>`,
    mount: (sh) => $$("[data-piece]", sh).forEach((b) => b.onclick = () => openPiece(b.dataset.piece)),
  });
}
