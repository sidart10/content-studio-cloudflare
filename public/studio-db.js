// Replaces the claude.ai artifact database (window.claude.use("db")) with Studio's own API, so the views written
// for the artifact run unchanged: db.collection(name).onSnapshot / .doc(id).set, db.doc("c/id").onSnapshot.
// It pulls only what changed (GET /api/changes?since=N) every 20 s while the app is open and at once when it comes
// back to the front. It also draws the freshness line and the red banner when a writer goes silent (the classic page),
// or hands that state to the redesigned app as a `studio:freshness` event.
(() => {
  "use strict";
  const POLL_MS = 20000;
  const docs = new Map(); // "collection/id" -> { collection, id, body }
  const colSubs = new Map(); // collection -> Set<fn>
  const docSubs = new Map(); // "collection/id" -> Set<fn>
  let since = 0;
  let loaded = false;
  let lastOk = 0;
  let fresh = null;
  let signedOut = false;
  let firstLoad;
  const firstLoadDone = new Promise((r) => (firstLoad = r));

  const key = (c, id) => `${c}/${id}`;
  const colSnap = (c) => {
    const list = [];
    for (const d of docs.values()) if (d.collection === c) list.push({ id: d.id, exists: true, data: () => d.body });
    return { docs: list, size: list.length, empty: list.length === 0 };
  };
  const docSnap = (c, id) => {
    const d = docs.get(key(c, id));
    return { id, exists: !!d, data: () => (d ? d.body : undefined) };
  };
  const fire = (set, snap) => set && set.forEach((fn) => { try { fn(snap()); } catch (e) { console.error(e); } });
  function notify(changedCols, changedDocs) {
    changedCols.forEach((c) => fire(colSubs.get(c), () => colSnap(c)));
    changedDocs.forEach((k) => { const [c, ...rest] = k.split("/"); const id = rest.join("/"); fire(docSubs.get(k), () => docSnap(c, id)); });
  }

  async function call(path, init) {
    const res = await fetch(path, { credentials: "same-origin", redirect: "manual", ...init, headers: { Accept: "application/json", ...(init && init.headers) } });
    // Access answers an expired session with a redirect to its login page.
    if (res.type === "opaqueredirect" || res.status === 0 || res.status === 401 || (res.status === 403 && !(res.headers.get("Content-Type") || "").includes("json"))) {
      signedOut = true; render(); throw new Error("signed out");
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.message || body.error || `HTTP ${res.status}`), { status: res.status, body });
    return body;
  }

  let pulling = null;
  function pull() {
    if (pulling) return pulling;
    pulling = (async () => {
      const cols = new Set(), keys = new Set();
      try {
        for (let i = 0; i < 50; i++) {
          const r = await call(`/api/changes?since=${since}&limit=2000`);
          for (const d of r.docs) {
            const k = key(d.collection, d.id);
            if (d.deleted) docs.delete(k); else docs.set(k, { collection: d.collection, id: d.id, body: d.body });
            cols.add(d.collection); keys.add(k);
          }
          since = r.seq; fresh = r.freshness; lastOk = Date.now(); signedOut = false;
          if (!r.more) break;
        }
      } catch (e) { console.warn("studio pull:", e.message); }
      finally {
        pulling = null;
        const wasLoaded = loaded; loaded = true;
        if (!wasLoaded) { colSubs.forEach((_, c) => cols.add(c)); docSubs.forEach((_, k) => keys.add(k)); firstLoad(); }
        notify(cols, keys); render();
      }
    })();
    return pulling;
  }

  function docRef(c, id) {
    return {
      id,
      onSnapshot(fn) {
        const k = key(c, id);
        if (!docSubs.has(k)) docSubs.set(k, new Set());
        docSubs.get(k).add(fn);
        if (loaded) fn(docSnap(c, id));
        return () => docSubs.get(k).delete(fn);
      },
      async get() { await firstLoadDone; return docSnap(c, id); },
      async set(body) {
        const r = await call(`/api/docs/${encodeURIComponent(c)}/${encodeURIComponent(id)}`, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body }),
        });
        docs.set(key(c, id), { collection: c, id, body });
        notify(new Set([c]), new Set([key(c, id)]));
        pull();
        return r;
      },
    };
  }

  const db = {
    collection(c) {
      return {
        doc: (id) => docRef(c, id),
        onSnapshot(fn) {
          if (!colSubs.has(c)) colSubs.set(c, new Set());
          colSubs.get(c).add(fn);
          if (loaded) fn(colSnap(c));
          return () => colSubs.get(c).delete(fn);
        },
        async get() { await firstLoadDone; return colSnap(c); },
      };
    },
    doc(path) { const [c, ...rest] = path.split("/"); return docRef(c, rest.join("/")); },
  };

  // the creator's taps that need an approval entry (#40): Post now / Schedule, approving a week's posts, and the still-OK
  // card. Each press gets its own id, so a retry after a dropped connection is still one entry.
  window.studio = Object.assign(window.studio || {}, {
    async approve(body) {
      const tap = body.tap || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^A-Za-z0-9]/g, "");
      const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, tap }) };
      let r;
      try { r = await call("/api/approvals", init); }
      catch (e) { if (e.status) throw e; r = await call("/api/approvals", init); } // network blip: same tap, stored once
      pull();
      return r;
    },
  });

  window.claude = Object.assign(window.claude || {}, {
    use: async (cap) => { if (cap !== "db") return null; pull(); await firstLoadDone; return db; },
  });

  // Freshness line and the red banner.
  const LABELS = { "mac-sync": "the Mac's sync", "ideas-run": "the ideas run" };
  const ago = (s) => s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
  const every = (s) => s < 5400 ? `${Math.round(s / 60)} min` : s < 129600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`;
  function el(id, tag, cls) {
    let e = document.getElementById(id);
    if (!e) { e = document.createElement(tag); e.id = id; if (cls) e.className = cls; }
    return e;
  }
  function render() {
    // The redesigned app (#52) draws its own freshness line and banner from this event.
    window.dispatchEvent(new CustomEvent("studio:freshness", { detail: { fresh, signedOut, lastOk, loaded } }));
    if (window.STUDIO_OWN_CHROME || !document.body) return;
    const banner = el("cs-banner", "div");
    const line = el("cs-fresh", "div");
    const shell = document.querySelector(".shell");
    if (!banner.isConnected) document.body.prepend(banner);
    if (!line.isConnected) (shell || document.body).append(line);
    const problems = [];
    if (signedOut) problems.push("Your sign-in ended.");
    else if (lastOk && Date.now() - lastOk > 3 * POLL_MS + 5000) problems.push(`Can't reach Studio's data. Last loaded ${ago((Date.now() - lastOk) / 1000)}.`);
    const writers = (fresh && fresh.writers) || [];
    writers.filter((w) => w.silent).forEach((w) =>
      problems.push(`${(LABELS[w.writer] || w.writer).replace(/^./, (x) => x.toUpperCase())} has not written since ${ago(w.age_s)} (expected every ${every(w.max_silence_s)}). What you see may be out of date.`));
    banner.hidden = problems.length === 0;
    banner.innerHTML = problems.map((p) => `<div>${p.replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"))}</div>`).join("")
      // The installed iPhone app has no reload button: a full navigation lets Access run its sign-in inside the app.
      + (signedOut ? `<div><button type="button" data-signin style="font:inherit;padding:6px 12px;border-radius:999px;border:0;background:#fff;color:#b3261e">Sign in again</button></div>` : "");
    const signin = banner.querySelector("[data-signin]");
    if (signin) signin.onclick = () => location.assign("/" + location.hash);
    line.textContent = writers.length
      ? "Data: " + writers.map((w) => `${LABELS[w.writer] || w.writer} ${ago(w.age_s)}`).join(" · ")
      : loaded ? "Data: no writer has sent anything yet" : "Loading…";
    line.classList.toggle("stale", writers.some((w) => w.silent));
  }
  const tick = () => { if (document.visibilityState === "visible") pull(); else render(); };
  setInterval(tick, POLL_MS);
  document.addEventListener("visibilitychange", tick);
  window.addEventListener("focus", tick);
  window.addEventListener("pageshow", tick);
  document.addEventListener("DOMContentLoaded", render);
})();
