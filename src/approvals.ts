// The approval ledger's Studio half (#40, spec sidart10/content-studio-cloudflare). A tap the creator makes in the app creates exactly
// one approval entry here, with the button he pressed, a scope and an expiry. Only his Access sign-in can create one;
// a service token reads them (GET /api/approvals) and the Mac copies them into the git ledger, where the spend gate
// and the post queue check them (tools/shared/spend_gate.py).
//
// Taps:
//   post     Post now / Schedule on a piece: an item approval for exactly that post (its spec's hash), and the
//            postqueue document the hourly post queue picks up, written together.
//   slate    Approve this week's posts: a slate approval listing each dated post of the week with its hash. Each one
//            may go out at its time; a post added or changed after the tap isn't covered and needs a new tap. A week
//            has one live slate: a new tap revokes the week's earlier ones in the same write.
//   revoke   Withdraw an approval (the monthly still-OK card).
//   confirm  Keep a standing approval (the same card).

import { ApiError, NAME_RE, MAX_DOC_BYTES } from "./store";

const TAP_RE = /^[A-Za-z0-9_-]{8,64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ITEM_GRACE_MS = 48 * 3600 * 1000; // an item approval lapses two days after its post time if it never went out
const MAX_AHEAD_MS = 92 * 24 * 3600 * 1000;

export const safeId = (id: string) => id.replace(/[^A-Za-z0-9_\-.~:@+]/g, "-").slice(0, 200);

// Canonical JSON (sorted keys, no spaces): the same bytes as Python's
// json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=False), so both sides hash a post the same way.
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(",")}}`;
}

export async function hashOf(v: unknown): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(v)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

interface Piece {
  id: string;
  title?: string;
  label?: string;
  platform?: string;
  status?: string;
  date?: string | null;
  time?: string | null;
  post_spec?: Record<string, unknown> | null;
}

async function readPiece(db: D1Database, piece: string): Promise<Piece | null> {
  const row = await db
    .prepare("SELECT body FROM docs WHERE collection = 'pieces' AND id = ? AND deleted = 0")
    .bind(safeId(piece))
    .first<{ body: string }>();
  return row ? (JSON.parse(row.body) as Piece) : null;
}

async function existing(db: D1Database, tap: string) {
  const row = await db.prepare("SELECT seq, op, entry_id, body FROM approvals WHERE tap = ?").bind(tap).first<{ seq: number; op: string; entry_id: string; body: string }>();
  return row ? { ok: true, repeated: true, seq: row.seq, op: row.op, id: row.entry_id, entry: JSON.parse(row.body) } : null;
}

function insertRow(db: D1Database, tap: string, op: string, entryId: string, body: unknown, email: string, at: string) {
  return db
    .prepare("INSERT INTO approvals (tap, op, entry_id, body, email, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (tap) DO NOTHING")
    .bind(tap, op, entryId, JSON.stringify(body), email, at);
}

function ownerDoc(db: D1Database, collection: string, id: string, body: unknown, email: string, at: string) {
  const text = JSON.stringify(body);
  if (text.length > MAX_DOC_BYTES) throw new ApiError(413, "doc_too_large");
  return db
    .prepare(
      `INSERT INTO docs (collection, id, body, version, writer, seq, deleted, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, (SELECT COALESCE(MAX(seq), 0) + 1 FROM docs), 0, ?6)
       ON CONFLICT (collection, id) DO UPDATE SET body = excluded.body, version = MAX(docs.version + 1, excluded.version),
         writer = excluded.writer, seq = excluded.seq, deleted = 0, updated_at = excluded.updated_at`,
    )
    .bind(collection, id, text, Date.now(), `sid:${email}`, at);
}

async function postTap(db: D1Database, a: Record<string, unknown>, tap: string, email: string, now: Date) {
  if (typeof a.piece !== "string" || !a.piece || a.piece.length > 300) throw new ApiError(400, "bad_piece");
  if (a.when !== "now" && a.when !== "later") throw new ApiError(400, "bad_when", "now or later");
  const p = await readPiece(db, a.piece);
  if (!p) throw new ApiError(404, "no_piece", "that post isn't in Studio any more; refresh and try again");
  if (!p.post_spec || typeof p.post_spec !== "object") throw new ApiError(409, "not_postable", "this piece has nothing ready to post");
  if (p.status === "posted") throw new ApiError(409, "already_posted");
  let at = now;
  if (a.when === "later") {
    at = new Date(String(a.at ?? ""));
    if (isNaN(at.getTime())) throw new ApiError(400, "bad_at", "pick the date and time");
    if (at.getTime() < now.getTime() - 5 * 60_000) throw new ApiError(400, "at_in_past", "that time has passed");
    if (at.getTime() > now.getTime() + MAX_AHEAD_MS) throw new ApiError(400, "at_too_far", "schedule within three months");
  }
  const spec: Record<string, unknown> = { ...p.post_spec };
  if (spec.platform === "tiktok") {
    if (a.ai_generated !== "yes" && a.ai_generated !== "no") throw new ApiError(400, "bad_ai_generated", "TikTok asks yes or no");
    spec.ai_generated = a.ai_generated;
  }
  const button = a.when === "now" ? "Post now" : "Schedule";
  const nowIso = now.toISOString();
  const atIso = at.toISOString();
  const entry = {
    id: `apr-studio-${tap}`,
    who: "sid_tapped",
    words: a.when === "now" ? "Post now" : `Schedule for ${atIso}`,
    button,
    scope_type: "item",
    scope_id: p.id,
    decision_types: ["publish"],
    budget: {},
    videos: null,
    platform: spec.platform ?? p.platform ?? null,
    spec_hash: await hashOf(spec),
    post_at: atIso,
    created: nowIso,
    expires: new Date(at.getTime() + ITEM_GRACE_MS).toISOString(),
    expires_when: "item_done",
    revoked: null,
    source: "studio-app",
  };
  const queued = {
    piece: p.id,
    spec,
    at: atIso,
    sid_said: `[Studio] ${button} pressed by the creator on ${nowIso} for ${spec.platform ?? p.platform}: ${p.title ?? p.label ?? p.id}`,
    queued_at: nowIso,
    approval: entry.id,
  };
  await db.batch([insertRow(db, tap, "add", entry.id, entry, email, nowIso), ownerDoc(db, "postqueue", safeId(p.id), queued, email, nowIso)]);
  return { ok: true, entry, postqueue: queued };
}

async function slateTap(db: D1Database, a: Record<string, unknown>, tap: string, email: string, now: Date) {
  const week = String(a.week ?? "");
  if (!DAY_RE.test(week) || new Date(`${week}T12:00:00Z`).getUTCDay() !== 1) throw new ApiError(400, "bad_week", "week is its Monday, YYYY-MM-DD");
  const end = addDays(week, 7);
  const { results } = await db
    .prepare(
      `SELECT body FROM docs WHERE collection = 'pieces' AND deleted = 0
         AND body->>'date' >= ?1 AND body->>'date' < ?2 AND body->>'post_spec' IS NOT NULL`,
    )
    .bind(week, end)
    .all<{ body: string }>();
  const pieces = results.map((r) => JSON.parse(r.body) as Piece).filter((p) => p.post_spec && p.date && p.time && p.status !== "posted");
  if (!pieces.length) throw new ApiError(400, "empty_slate", "nothing dated and ready to post that week");
  const items = await Promise.all(
    pieces.map(async (p) => ({
      piece: p.id,
      date: p.date as string,
      time: p.time as string,
      platform: p.platform ?? (p.post_spec as Record<string, unknown>).platform ?? null,
      title: p.title ?? p.label ?? null,
      spec_hash: await hashOf({ spec: p.post_spec, date: p.date, time: p.time }),
    })),
  );
  items.sort((x, y) => `${x.date}T${x.time}${x.piece}`.localeCompare(`${y.date}T${y.time}${y.piece}`));
  const nowIso = now.toISOString();
  const entry = {
    id: `apr-studio-${tap}`,
    who: "sid_tapped",
    words: `Approve this week's ${items.length} posts (week of ${week})`,
    button: "Approve this week's posts",
    scope_type: "slate",
    scope_id: `week-${week}`,
    decision_types: ["publish"],
    budget: {},
    videos: null,
    items,
    created: nowIso,
    // Midnight Pacific after the week's Sunday, plus a day for a post that slips.
    expires: `${addDays(week, 8)}T08:00:00Z`,
    expires_when: null,
    revoked: null,
    source: "studio-app",
  };
  // One live approval per week (2026-12-01): three taps on one week made three live slates, the Mac queued a post
  // for each, and the noon slot went out 4x. A new tap replaces the week's earlier approvals in the same write.
  const { results: older } = await db
    .prepare(
      `SELECT entry_id FROM approvals WHERE op = 'add' AND body->>'scope_type' = 'slate' AND body->>'scope_id' = ?1
         AND entry_id NOT IN (SELECT entry_id FROM approvals WHERE op = 'revoke')`,
    )
    .bind(entry.scope_id)
    .all<{ entry_id: string }>();
  const replaces = older.map((r) => r.entry_id).filter((id) => id !== entry.id);
  const full = { ...entry, ...(replaces.length ? { replaces } : {}) };
  await db.batch([
    insertRow(db, tap, "add", entry.id, full, email, nowIso),
    ...replaces.map((id, i) =>
      insertRow(db, `${tap.slice(0, 56)}-sup${i}`, "revoke", id, { reason: `replaced by ${entry.id}, a newer approval of the same week` }, email, nowIso),
    ),
  ]);
  return { ok: true, entry: full };
}

async function markTap(db: D1Database, a: Record<string, unknown>, tap: string, email: string, now: Date, op: "revoke" | "confirm") {
  if (typeof a.id !== "string" || !NAME_RE.test(a.id)) throw new ApiError(400, "bad_id");
  const reason = a.reason === undefined ? null : String(a.reason).slice(0, 300);
  const body = op === "revoke" ? { reason: reason || "withdrawn in Studio" } : {};
  await insertRow(db, tap, op, a.id, body, email, now.toISOString()).run();
  return { ok: true, op, id: a.id };
}

// the creator's tap. The caller has already checked that this is the owner's Access identity.
export async function approve(db: D1Database, input: unknown, email: string, now = new Date()) {
  const a = (input ?? {}) as Record<string, unknown>;
  if (typeof a.tap !== "string" || !TAP_RE.test(a.tap)) throw new ApiError(400, "bad_tap", "each press carries its own id");
  const seen = await existing(db, a.tap);
  if (seen) return seen; // a retried or double tap: still one entry
  if (a.action === "post") return postTap(db, a, a.tap, email, now);
  if (a.action === "slate") return slateTap(db, a, a.tap, email, now);
  if (a.action === "revoke" || a.action === "confirm") return markTap(db, a, a.tap, email, now, a.action);
  throw new ApiError(400, "bad_action", "post, slate, revoke or confirm");
}

// Every ledger row after `since`, oldest first. The Mac imports them; the app reads them too.
export async function listApprovals(db: D1Database, since: number, limit: number) {
  const { results } = await db
    .prepare("SELECT seq, tap, op, entry_id, body, at FROM approvals WHERE seq > ?1 ORDER BY seq LIMIT ?2")
    .bind(since, limit + 1)
    .all<{ seq: number; tap: string; op: string; entry_id: string; body: string; at: string }>();
  const more = results.length > limit;
  const rows = (more ? results.slice(0, limit) : results).map((r) => ({ ...r, body: JSON.parse(r.body) }));
  return { seq: rows.length ? rows[rows.length - 1].seq : since, more, rows };
}
