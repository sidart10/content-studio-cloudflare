// Studio's document store on D1. Documents keep the collection/doc shape the claude.ai artifact database used, so
// today's Studio views run unchanged. Each statement below handles a whole batch through json_each, so one batch
// request costs a handful of D1 queries whatever its size (the free plan allows 50 per invocation).

// Collections only the creator writes, from the app. A service token can read them (the Mac applies the creator's decisions and
// posted marks) but never write them. `approvals` is reserved for the approval ledger (#41).
// `cutnotes` holds the beat notes the creator sends from a cut review in the Make tab (#43): notes only, no posting or
// spending authority, so the app saves them with a plain PUT.
export const OWNER_COLLECTIONS = new Set(["decisions", "lanes", "posted", "postqueue", "requests", "approvals", "cutnotes"]);
// Of those, the ones the app saves with a plain PUT. A queued post and an approval are written only by a tap
// (POST /api/approvals), so every queued post carries the approval entry that covers it (#40).
export const OWNER_PUT_COLLECTIONS = new Set(["decisions", "lanes", "posted", "requests", "cutnotes"]);

export const NAME_RE = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
export const WRITER_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const MAX_DOC_BYTES = 900_000;
export const MAX_WRITES_PER_REQUEST = 200;
export const DEFAULT_MAX_SILENCE_S = 26 * 3600;

export interface Write {
  op: "set" | "delete";
  collection: string;
  doc_id: string;
  body?: unknown;
}

export interface Batch {
  writer: string;
  version: number;
  part?: number;
  parts?: number;
  max_silence_s?: number;
  replace?: string[];
  writes: Write[];
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

const nowIso = () => new Date().toISOString();

export function validateBatch(input: unknown): Batch {
  if (!input || typeof input !== "object") throw new ApiError(400, "bad_batch", "batch must be a JSON object");
  const b = input as Record<string, unknown>;
  if (typeof b.writer !== "string" || !WRITER_RE.test(b.writer)) throw new ApiError(400, "bad_writer");
  if (typeof b.version !== "number" || !Number.isSafeInteger(b.version) || b.version <= 0)
    throw new ApiError(400, "bad_version", "version must be a positive integer (newer batches use a bigger one)");
  const parts = b.parts === undefined ? 1 : b.parts;
  const part = b.part === undefined ? 1 : b.part;
  if (!Number.isInteger(parts) || !Number.isInteger(part) || (part as number) < 1 || (part as number) > (parts as number))
    throw new ApiError(400, "bad_part");
  const silence = b.max_silence_s === undefined ? DEFAULT_MAX_SILENCE_S : b.max_silence_s;
  if (!Number.isInteger(silence) || (silence as number) < 60) throw new ApiError(400, "bad_max_silence");
  const replace = b.replace === undefined ? [] : b.replace;
  if (!Array.isArray(replace) || !replace.every((c) => typeof c === "string" && NAME_RE.test(c)))
    throw new ApiError(400, "bad_replace");
  if (!Array.isArray(b.writes)) throw new ApiError(400, "bad_writes");
  if (b.writes.length > MAX_WRITES_PER_REQUEST) throw new ApiError(413, "too_many_writes");
  const writes: Write[] = b.writes.map((w: unknown) => {
    const x = (w ?? {}) as Record<string, unknown>;
    if (x.op !== "set" && x.op !== "delete") throw new ApiError(400, "bad_op");
    if (typeof x.collection !== "string" || !NAME_RE.test(x.collection)) throw new ApiError(400, "bad_collection");
    if (typeof x.doc_id !== "string" || !NAME_RE.test(x.doc_id)) throw new ApiError(400, "bad_doc_id");
    if (x.op === "set") {
      if (x.body === undefined || x.body === null || typeof x.body !== "object")
        throw new ApiError(400, "bad_body", `${x.collection}/${x.doc_id}: body must be an object`);
      if (JSON.stringify(x.body).length > MAX_DOC_BYTES) throw new ApiError(413, "doc_too_large", `${x.collection}/${x.doc_id}`);
    }
    return { op: x.op, collection: x.collection, doc_id: x.doc_id, body: x.body };
  });
  for (const c of [...replace, ...writes.map((w) => w.collection)]) {
    if (OWNER_COLLECTIONS.has(c)) throw new ApiError(403, "owner_only_collection", `only the creator writes ${c}`);
  }
  return {
    writer: b.writer,
    version: b.version,
    part: part as number,
    parts: parts as number,
    max_silence_s: silence as number,
    replace: replace as string[],
    writes,
  };
}

// Apply one versioned batch from a machine writer.
// - A batch older than the writer's newest is refused (409 stale_batch): a late retry never undoes a newer sync.
// - A document only changes when the incoming version is at least the stored one.
// - On the last part, documents in `replace` collections that this writer owns and this batch didn't touch are
//   deleted: the newer batch replaces the older one.
export async function applyBatch(db: D1Database, batch: Batch) {
  const last = await db
    .prepare("SELECT last_version FROM writers WHERE writer = ?")
    .bind(batch.writer)
    .first<{ last_version: number }>();
  if (last && last.last_version > batch.version) {
    throw new ApiError(409, "stale_batch", `writer ${batch.writer} already sent version ${last.last_version}`);
  }
  const now = nowIso();
  const sets = batch.writes
    .filter((w) => w.op === "set")
    .map((w) => ({ c: w.collection, i: w.doc_id, b: JSON.stringify(w.body) }));
  const dels = batch.writes.filter((w) => w.op === "delete").map((w) => ({ c: w.collection, i: w.doc_id }));
  const stmts: D1PreparedStatement[] = [];
  if (sets.length) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO docs (collection, id, body, version, writer, seq, deleted, updated_at)
           SELECT j.value->>'c', j.value->>'i', j.value->>'b', ?1, ?2,
                  (SELECT COALESCE(MAX(seq), 0) FROM docs) + j.key + 1, 0, ?3
           FROM json_each(?4) AS j WHERE true
           ON CONFLICT (collection, id) DO UPDATE SET
             seq = CASE WHEN docs.deleted = 0 AND docs.body IS excluded.body THEN docs.seq ELSE excluded.seq END,
             updated_at = CASE WHEN docs.deleted = 0 AND docs.body IS excluded.body THEN docs.updated_at ELSE excluded.updated_at END,
             body = excluded.body, version = excluded.version, writer = excluded.writer, deleted = 0
           WHERE excluded.version >= docs.version`,
        )
        .bind(batch.version, batch.writer, now, JSON.stringify(sets)),
    );
  }
  if (dels.length) {
    stmts.push(
      db
        .prepare(
          `UPDATE docs SET deleted = 1, body = NULL, version = ?1, writer = ?2, updated_at = ?3, seq = t.base + t.rn
           FROM (SELECT d.collection AS c, d.id AS i, row_number() OVER (ORDER BY d.collection, d.id) AS rn,
                        (SELECT MAX(seq) FROM docs) AS base
                 FROM docs d JOIN json_each(?4) j ON d.collection = j.value->>'c' AND d.id = j.value->>'i'
                 WHERE d.deleted = 0 AND d.version <= ?1) AS t
           WHERE docs.collection = t.c AND docs.id = t.i`,
        )
        .bind(batch.version, batch.writer, now, JSON.stringify(dels)),
    );
  }
  const final = batch.part === batch.parts;
  if (final && batch.replace?.length) {
    stmts.push(
      db
        .prepare(
          `UPDATE docs SET deleted = 1, body = NULL, updated_at = ?3, seq = t.base + t.rn
           FROM (SELECT d.collection AS c, d.id AS i, row_number() OVER (ORDER BY d.collection, d.id) AS rn,
                        (SELECT MAX(seq) FROM docs) AS base
                 FROM docs d
                 WHERE d.collection IN (SELECT value FROM json_each(?4)) AND d.writer = ?2
                   AND d.version < ?1 AND d.deleted = 0) AS t
           WHERE docs.collection = t.c AND docs.id = t.i`,
        )
        .bind(batch.version, batch.writer, now, JSON.stringify(batch.replace)),
    );
  }
  stmts.push(
    db
      .prepare(
        `INSERT INTO writers (writer, last_version, last_seen, max_silence_s, last_batch) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (writer) DO UPDATE SET last_version = MAX(writers.last_version, excluded.last_version),
           last_seen = excluded.last_seen, max_silence_s = excluded.max_silence_s, last_batch = excluded.last_batch`,
      )
      .bind(
        batch.writer,
        batch.version,
        now,
        batch.max_silence_s,
        JSON.stringify({ version: batch.version, part: batch.part, parts: batch.parts, writes: batch.writes.length }),
      ),
  );
  await db.batch(stmts);
  return { ok: true, writer: batch.writer, version: batch.version, part: batch.part, parts: batch.parts, writes: batch.writes.length };
}

// the creator's own write from the app (an idea decision, a lane, a posted mark, a queued post, a refresh request).
export async function ownerSet(db: D1Database, collection: string, id: string, body: unknown, email: string) {
  if (!NAME_RE.test(collection) || !NAME_RE.test(id)) throw new ApiError(400, "bad_name");
  if (!OWNER_COLLECTIONS.has(collection)) throw new ApiError(403, "not_owner_collection", `${collection} is written by the agent`);
  if (!OWNER_PUT_COLLECTIONS.has(collection)) throw new ApiError(403, "tap_only", `${collection} is written by a tap (POST /api/approvals)`);
  if (!body || typeof body !== "object") throw new ApiError(400, "bad_body");
  const text = JSON.stringify(body);
  if (text.length > MAX_DOC_BYTES) throw new ApiError(413, "doc_too_large");
  const version = Date.now();
  const row = await db
    .prepare(
      `INSERT INTO docs (collection, id, body, version, writer, seq, deleted, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, (SELECT COALESCE(MAX(seq), 0) + 1 FROM docs), 0, ?6)
       ON CONFLICT (collection, id) DO UPDATE SET body = excluded.body, version = MAX(docs.version + 1, excluded.version),
         writer = excluded.writer, seq = excluded.seq, deleted = 0, updated_at = excluded.updated_at
       RETURNING seq, version`,
    )
    .bind(collection, id, text, version, `sid:${email}`, nowIso())
    .first<{ seq: number; version: number }>();
  return { ok: true, collection, id, ...row };
}

// Collections whose documents a machine may clear once it has applied them (an idea pick recorded in the idea bank,
// a posted mark verified, a queued post handed to the post queue, a refresh request started). Never `approvals`.
export const ACKABLE_COLLECTIONS = new Set(["decisions", "lanes", "posted", "postqueue", "requests", "cutnotes"]);
const STATUS_FIELDS = ["status", "started_at", "finished_at", "error", "confirm"] as const;
// Statuses a machine may set: a refresh request moves along; a queued post the cloud run couldn't accept as the creator's
// send it is marked needs_confirm, and the app offers the one-word confirm in a Claude session instead (#40).
const ACK_STATUSES: Record<string, RegExp> = { requests: /^(started|failed|done)$/, postqueue: /^needs_confirm$/ };

// A machine acknowledges one of the creator's taps: delete it, or (requests only) move its status along. Pinned to the
// version it read, so a tap the creator changed in the meantime is never lost (409 version_changed).
export async function ack(db: D1Database, collection: string, id: string, input: unknown, writer: string) {
  if (!NAME_RE.test(collection) || !NAME_RE.test(id)) throw new ApiError(400, "bad_name");
  if (!ACKABLE_COLLECTIONS.has(collection)) throw new ApiError(403, "not_ackable", `machines can't change ${collection}`);
  const a = (input ?? {}) as Record<string, unknown>;
  if (typeof a.version !== "number" || !Number.isSafeInteger(a.version)) throw new ApiError(400, "bad_version");
  const row = await db
    .prepare("SELECT body, version FROM docs WHERE collection = ? AND id = ? AND deleted = 0")
    .bind(collection, id)
    .first<{ body: string; version: number }>();
  if (!row) throw new ApiError(404, "not_found");
  if (row.version !== a.version) throw new ApiError(409, "version_changed", `${collection}/${id} changed since it was read`);
  const now = nowIso();
  if (a.delete === true) {
    await db
      .prepare(
        `UPDATE docs SET deleted = 1, body = NULL, version = version + 1, writer = ?3, updated_at = ?4,
           seq = (SELECT MAX(seq) FROM docs) + 1
         WHERE collection = ?1 AND id = ?2 AND version = ?5 AND deleted = 0`,
      )
      .bind(collection, id, writer, now, a.version)
      .run();
    return { ok: true, collection, id, deleted: true };
  }
  if (!ACK_STATUSES[collection]) throw new ApiError(400, "delete_only", `${collection} documents can only be deleted once applied`);
  const patch: Record<string, string> = {};
  for (const f of STATUS_FIELDS) {
    if (a[f] === undefined) continue;
    if (typeof a[f] !== "string" || (a[f] as string).length > 500) throw new ApiError(400, "bad_field", f);
    patch[f] = a[f] as string;
  }
  if (!patch.status || !ACK_STATUSES[collection].test(patch.status))
    throw new ApiError(400, "bad_status", collection === "requests" ? "started, failed or done" : "needs_confirm");
  const body = { ...JSON.parse(row.body), ...patch };
  const res = await db
    .prepare(
      `UPDATE docs SET body = ?3, version = version + 1, writer = ?4, updated_at = ?5, seq = (SELECT MAX(seq) FROM docs) + 1
       WHERE collection = ?1 AND id = ?2 AND version = ?6 AND deleted = 0 RETURNING version`,
    )
    .bind(collection, id, JSON.stringify(body), writer, now, a.version)
    .first<{ version: number }>();
  return { ok: true, collection, id, version: res?.version, body };
}

export async function changes(db: D1Database, since: number, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT collection, id, body, deleted, seq, version, updated_at FROM docs WHERE seq > ?1 ORDER BY seq LIMIT ?2`,
    )
    .bind(since, limit + 1)
    .all<{ collection: string; id: string; body: string | null; deleted: number; seq: number; version: number; updated_at: string }>();
  const more = results.length > limit;
  const rows = more ? results.slice(0, limit) : results;
  return {
    seq: rows.length ? rows[rows.length - 1].seq : since,
    more,
    docs: rows.map((r) => ({
      collection: r.collection,
      id: r.id,
      deleted: !!r.deleted,
      version: r.version,
      updated_at: r.updated_at,
      body: r.deleted || r.body === null ? null : JSON.parse(r.body),
    })),
  };
}

export async function listCollection(db: D1Database, collection: string) {
  if (!NAME_RE.test(collection)) throw new ApiError(400, "bad_name");
  const { results } = await db
    .prepare(`SELECT id, body, version, updated_at FROM docs WHERE collection = ? AND deleted = 0 ORDER BY id`)
    .bind(collection)
    .all<{ id: string; body: string; version: number; updated_at: string }>();
  return results.map((r) => ({ id: r.id, version: r.version, updated_at: r.updated_at, body: JSON.parse(r.body) }));
}

export async function getDoc(db: D1Database, collection: string, id: string) {
  if (!NAME_RE.test(collection) || !NAME_RE.test(id)) throw new ApiError(400, "bad_name");
  const r = await db
    .prepare(`SELECT body, version, updated_at FROM docs WHERE collection = ? AND id = ? AND deleted = 0`)
    .bind(collection, id)
    .first<{ body: string; version: number; updated_at: string }>();
  if (!r) throw new ApiError(404, "not_found");
  return { id, version: r.version, updated_at: r.updated_at, body: JSON.parse(r.body) };
}

// Freshness: each machine writer says how long it may stay quiet (max_silence_s). Past that, it is silent and the
// app shows a red banner naming it.
export async function freshness(db: D1Database, now = Date.now()) {
  const { results } = await db
    .prepare(`SELECT writer, last_version, last_seen, max_silence_s FROM writers ORDER BY writer`)
    .all<{ writer: string; last_version: number; last_seen: string; max_silence_s: number }>();
  const writers = results.map((w) => {
    const age_s = Math.max(0, Math.round((now - Date.parse(w.last_seen)) / 1000));
    return { writer: w.writer, last_seen: w.last_seen, age_s, max_silence_s: w.max_silence_s, silent: age_s > w.max_silence_s };
  });
  return { checked_at: new Date(now).toISOString(), writers, silent: writers.filter((w) => w.silent).map((w) => w.writer) };
}

export async function appendDecisionLog(db: D1Database, writer: string, entries: unknown) {
  if (!WRITER_RE.test(writer)) throw new ApiError(400, "bad_writer");
  if (!Array.isArray(entries) || entries.length > MAX_WRITES_PER_REQUEST) throw new ApiError(400, "bad_entries");
  const rows = entries.map((e) => {
    const x = (e ?? {}) as Record<string, unknown>;
    if (typeof x.id !== "string" || !NAME_RE.test(x.id)) throw new ApiError(400, "bad_entry_id");
    if (typeof x.at !== "string") throw new ApiError(400, "bad_entry_at");
    return { i: x.id, a: x.at, b: JSON.stringify(x) };
  });
  const before = await db.prepare("SELECT COUNT(*) AS n FROM decision_log").first<{ n: number }>();
  await db
    .prepare(
      `INSERT OR IGNORE INTO decision_log (id, writer, at, body, received_at)
       SELECT j.value->>'i', ?1, j.value->>'a', j.value->>'b', ?2 FROM json_each(?3) AS j`,
    )
    .bind(writer, nowIso(), JSON.stringify(rows))
    .run();
  const after = await db.prepare("SELECT COUNT(*) AS n FROM decision_log").first<{ n: number }>();
  return { ok: true, received: rows.length, stored: (after?.n ?? 0) - (before?.n ?? 0) };
}
