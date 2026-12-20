// The media store (content-agent#42): the creator's masters, project assets, libraries and Mac job results in the private
// R2 bucket, reachable only through this Worker behind Cloudflare Access.
//
// Nobody outside the Worker holds R2 credentials: cloud sessions and the Mac send the existing Access service token,
// and every byte streams through here. The bucket has no public access, no r2.dev URL and no custom domain.
//
// Layout (bucket keys, beside the older `<sha256>.jpg`, `make/` and `voice/` keys, which this module never touches):
//   projects/<project>/<path>        mirrors workspace/1-Projects/<project>/<path>     Mac pushes, one way
//   libraries/<library>/<path>       mirrors workspace/4-Resources/<library>/<path>    Mac pushes, one way
//   jobs/<job_id>/<name>             a Mac job's media results (#51)                   Mac writes
//   inbox/<run>/<target key>         what a cloud run made, until the Mac files it      anyone writes, never overwrites
//   quarantine/<key>                 an object whose bytes didn't match their sha256    moved here, never served as good
//   trash/<YYYY-MM-DD>/<key>         what a push or a filing removed                    moved here, never hard-deleted
//
// Routes (all under /api/store/; the creator may read, service tokens read and write by the rules below):
//   GET    /api/store/list?prefix=&cursor=&limit=       objects with size, sha256, writer, uploaded
//   GET    /api/store/status                            count and bytes per area
//   HEAD   /api/store/object/<key>                      exists? X-Content-SHA256, Content-Length
//   GET    /api/store/object/<key>                      stream it (byte ranges supported)
//   PUT    /api/store/object/<key>                      up to 95 MB; X-Content-SHA256 required, R2 checks it
//   POST   /api/store/uploads                           {key, sha256, size}: start a multipart upload (big masters)
//   PUT    /api/store/uploads/<id>/<part>?key=          one part (5-95 MB, the last may be smaller)
//   POST   /api/store/uploads/<id>/complete             {key, parts: [{partNumber, etag}]}
//   DELETE /api/store/uploads/<id>?key=                 abort
//   DELETE /api/store/object/<key>                      moves it to trash/<today>/<key>
//   POST   /api/store/quarantine                        {key, reason, found_sha256?}: moves it to quarantine/<key>
//   POST   /api/store/shares, DELETE /api/store/shares/<t>  short-lived public link to one master (src/share.ts)
//
// Who may write where. Everyone with the service token may write inbox/ (never over an existing object). projects/,
// libraries/ and jobs/ writes, deletes and quarantines are the Mac's: when MEDIA_MAC_CLIENT_IDS (a comma list of
// service-token client ids) is set, only those ids may make them; until the creator issues the Mac its own token the cloud and
// the Mac share one token and the agent-side tool enforces the split (tools/workspace/media_store.py).
//
// Hashes. A single PUT passes the sha256 to R2, which refuses the write when the bytes differ. A multipart upload
// records the sha256 the client claimed (`verified: client`); every reader re-hashes what it downloads and moves a
// mismatch to quarantine/ (the Worker can't hash a 1 GB file inside the Free plan's CPU limit).

import type { Identity } from "./auth";
import { sharesApi } from "./share";

export const AREAS = ["projects", "libraries", "jobs", "inbox", "quarantine", "trash"] as const;
const MAC_AREAS = new Set(["projects", "libraries", "jobs"]);
export const MAX_PUT_BYTES = 95 * 1024 * 1024; // under the Free plan's 100 MB request body limit
export const PART_BYTES = 50 * 1024 * 1024;
const MIN_PART_BYTES = 5 * 1024 * 1024;
const MAX_KEY_BYTES = 900;
const SHA_RE = /^[a-f0-9]{64}$/;

const HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
};

const TYPES: Record<string, string> = {
  mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska", webm: "video/webm",
  wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", aiff: "audio/aiff", ogg: "audio/ogg", flac: "audio/flac",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic",
  json: "application/json", srt: "text/plain", vtt: "text/vtt", txt: "text/plain", md: "text/markdown",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...HEADERS } });
}
const refuse = (status: number, error: string, message: string) => json({ ok: false, error, message }, status);

// A store key: area/segment/..., no empty, "." or ".." segments, no backslashes or control characters.
export function checkKey(key: string): string | null {
  if (!key || new TextEncoder().encode(key).length > MAX_KEY_BYTES) return "key is 1 to 900 bytes";
  if (/[\u0000-\u001f\u007f\\]/.test(key)) return "no control characters or backslashes";
  const parts = key.split("/");
  if (!(AREAS as readonly string[]).includes(parts[0])) return `key starts with one of ${AREAS.join(", ")}`;
  if (parts.length < 3) return "key is <area>/<name>/<path>";
  if (parts.some((p) => p === "" || p === "." || p === "..")) return "no empty, '.' or '..' segments";
  return null;
}

const area = (key: string) => key.split("/")[0];

function macIds(env: Env): Set<string> | null {
  const raw = ((env as unknown as Record<string, string | undefined>).MEDIA_MAC_CLIENT_IDS || "").trim();
  return raw ? new Set(raw.split(",").map((s) => s.trim()).filter(Boolean)) : null;
}

function isMac(env: Env, who: Identity): boolean {
  if (who.role !== "service") return false;
  const ids = macIds(env);
  return ids === null || ids.has(who.clientId);
}

// Who may write this key (PUT or multipart). Returns a refusal or null.
function mayWrite(env: Env, who: Identity, key: string): Response | null {
  if (who.role !== "service") return refuse(403, "service_only", "media comes from the Mac and cloud runs");
  const a = area(key);
  if (a === "inbox") return null;
  if (MAC_AREAS.has(a)) return isMac(env, who) ? null : refuse(403, "mac_only", `${a}/ is pushed from the Mac; cloud runs write inbox/`);
  return refuse(403, "not_writable", `${a}/ is filled only by moves (quarantine, delete)`);
}

function writerOf(who: Identity, request: Request): string {
  const told = (request.headers.get("X-Store-Writer") || "").slice(0, 80).replace(/[^\w.:@-]/g, "");
  return who.role === "service" ? `${who.clientId}${told ? ` (${told})` : ""}` : "owner";
}

function contentType(key: string) {
  const ext = key.split(".").pop()?.toLowerCase() || "";
  return TYPES[ext] || "application/octet-stream";
}

function row(o: R2Object) {
  const m = o.customMetadata || {};
  return {
    key: o.key,
    size: o.size,
    sha256: m.sha256 || null,
    verified: m.verified || null,
    writer: m.writer || null,
    uploaded: o.uploaded.toISOString(),
    ...(m.reason ? { reason: m.reason } : {}),
    ...(m.from ? { from: m.from } : {}),
  };
}

export function parseRange(header: string | null, size: number): { offset: number; length: number } | null | "bad" {
  if (!header) return null;
  const m = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return "bad";
  let start: number, end: number;
  if (!m[1]) {
    const n = Number(m[2]);
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start >= size || start > end) return "bad";
  return { offset: start, length: end - start + 1 };
}

// Copy an object to a new key (streamed, R2 to R2) and remove the old one: the only way anything leaves its place.
async function move(env: Env, from: string, to: string, extra: Record<string, string>): Promise<boolean> {
  const obj = await env.MEDIA.get(from);
  if (!obj) return false;
  const { readable, writable } = new FixedLengthStream(obj.size);
  const pipe = obj.body.pipeTo(writable);
  await env.MEDIA.put(to, readable, {
    httpMetadata: obj.httpMetadata,
    customMetadata: { ...(obj.customMetadata || {}), ...extra, from },
  });
  await pipe;
  await env.MEDIA.delete(from);
  return true;
}

const today = () => new Date().toISOString().slice(0, 10);

async function list(env: Env, url: URL) {
  const prefix = url.searchParams.get("prefix") || "";
  if (!AREAS.some((a) => prefix === a || prefix.startsWith(`${a}/`))) {
    return refuse(400, "bad_prefix", `prefix starts with one of ${AREAS.join(", ")}`);
  }
  const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get("limit") || "1000")));
  const res = await env.MEDIA.list({
    prefix,
    limit,
    cursor: url.searchParams.get("cursor") || undefined,
    include: ["customMetadata"],
  });
  return json({
    ok: true,
    prefix,
    objects: res.objects.map(row),
    truncated: res.truncated,
    cursor: res.truncated ? res.cursor : null,
  });
}

async function status(env: Env) {
  const areas: Record<string, { objects: number; bytes: number; truncated: boolean }> = {};
  for (const a of AREAS) {
    let cursor: string | undefined;
    let objects = 0, bytes = 0, pages = 0, truncated = false;
    do {
      const res = await env.MEDIA.list({ prefix: `${a}/`, limit: 1000, cursor });
      for (const o of res.objects) {
        objects++;
        bytes += o.size;
      }
      cursor = res.truncated ? res.cursor : undefined;
      truncated = !!cursor && ++pages >= 20;
    } while (cursor && !truncated);
    areas[a] = { objects, bytes, truncated };
  }
  return json({ ok: true, areas });
}

async function putObject(request: Request, env: Env, who: Identity, key: string) {
  const bad = mayWrite(env, who, key);
  if (bad) return bad;
  const sha = (request.headers.get("X-Content-SHA256") || "").toLowerCase();
  if (!SHA_RE.test(sha)) return refuse(400, "sha256_required", "X-Content-SHA256 is the file's sha256 (hex)");
  const len = Number(request.headers.get("Content-Length") || "-1");
  if (!(len > 0)) return refuse(411, "length_required", "Content-Length is required (1 byte to 95 MB)");
  if (len > MAX_PUT_BYTES) return refuse(413, "too_large", "over 95 MB: use a multipart upload (POST /api/store/uploads)");
  const head = await env.MEDIA.head(key);
  if (head) {
    if (head.customMetadata?.sha256 === sha) return json({ ok: true, key, sha256: sha, size: head.size, unchanged: true });
    if (area(key) === "inbox") return refuse(409, "exists", "inbox objects are never overwritten; use a new run folder");
  }
  const ifMatch = (request.headers.get("X-If-Match-SHA256") || "").toLowerCase();
  if (ifMatch && ifMatch !== (head?.customMetadata?.sha256 || "none")) {
    return refuse(412, "changed", "the stored object isn't the one this write expected");
  }
  if (!request.body) return refuse(400, "empty", "no body");
  try {
    const put = await env.MEDIA.put(key, request.body, {
      sha256: sha,
      httpMetadata: { contentType: contentType(key) },
      customMetadata: { sha256: sha, verified: "r2", writer: writerOf(who, request) },
    });
    return json({ ok: true, key, sha256: sha, size: put?.size ?? len });
  } catch (e) {
    const msg = String(e);
    if (/sha-?256|checksum|digest/i.test(msg)) return refuse(400, "hash_mismatch", "the bytes don't match X-Content-SHA256; nothing was stored");
    throw e;
  }
}

async function getObject(request: Request, env: Env, key: string, headOnly: boolean) {
  const head = await env.MEDIA.head(key);
  if (!head) return new Response(headOnly ? null : JSON.stringify({ ok: false, error: "not_found" }), { status: 404, headers: HEADERS });
  const base: Record<string, string> = {
    ...HEADERS,
    "Content-Type": head.httpMetadata?.contentType || contentType(key),
    "Accept-Ranges": "bytes",
    ETag: head.httpEtag,
    "X-Content-SHA256": head.customMetadata?.sha256 || "",
    "X-Store-Verified": head.customMetadata?.verified || "",
  };
  if (headOnly) return new Response(null, { status: 200, headers: { ...base, "Content-Length": String(head.size) } });
  const range = parseRange(request.headers.get("Range"), head.size);
  if (range === "bad") return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${head.size}` } });
  const obj = await env.MEDIA.get(key, range ? { range } : undefined);
  if (!obj) return refuse(404, "not_found", "no such object");
  if (range) {
    return new Response(obj.body, {
      status: 206,
      headers: { ...base, "Content-Length": String(range.length), "Content-Range": `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}` },
    });
  }
  return new Response(obj.body, { status: 200, headers: { ...base, "Content-Length": String(head.size) } });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > 200_000) throw new StoreError(413, "too_large");
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new StoreError(400, "bad_json");
}

class StoreError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message || code);
  }
}

async function uploads(request: Request, env: Env, who: Identity, url: URL, rest: string) {
  const method = request.method;
  if (rest === "" && method === "POST") {
    const b = await readBody(request);
    const key = String(b.key || "");
    const sha = String(b.sha256 || "").toLowerCase();
    const size = Number(b.size);
    const why = checkKey(key);
    if (why) return refuse(400, "bad_key", why);
    const bad = mayWrite(env, who, key);
    if (bad) return bad;
    if (!SHA_RE.test(sha)) return refuse(400, "sha256_required", "sha256 is the whole file's sha256 (hex)");
    if (!(size > 0)) return refuse(400, "size_required", "size is the file's bytes");
    const head = await env.MEDIA.head(key);
    if (head?.customMetadata?.sha256 === sha) return json({ ok: true, key, unchanged: true });
    if (head && area(key) === "inbox") return refuse(409, "exists", "inbox objects are never overwritten");
    const up = await env.MEDIA.createMultipartUpload(key, {
      httpMetadata: { contentType: contentType(key) },
      customMetadata: { sha256: sha, verified: "client", writer: writerOf(who, request), size: String(size) },
    });
    return json({ ok: true, key, uploadId: up.uploadId, partBytes: PART_BYTES, parts: Math.ceil(size / PART_BYTES) });
  }
  const m = rest.match(/^([^/]+)(?:\/(\d+|complete))?$/);
  if (!m) return refuse(404, "no_route", `${method} /api/store/uploads/${rest}`);
  const uploadId = decodeURIComponent(m[1]);
  const step = m[2];
  if (step === "complete" && method === "POST") {
    const b = await readBody(request);
    const key = String(b.key || "");
    const why = checkKey(key);
    if (why) return refuse(400, "bad_key", why);
    const bad = mayWrite(env, who, key);
    if (bad) return bad;
    const parts = Array.isArray(b.parts) ? (b.parts as { partNumber: number; etag: string }[]) : [];
    if (!parts.length) return refuse(400, "parts_required", "parts: [{partNumber, etag}]");
    const done = await env.MEDIA.resumeMultipartUpload(key, uploadId).complete(parts);
    return json({ ok: true, key, size: done.size, sha256: done.customMetadata?.sha256 || null, verified: "client" });
  }
  const key = url.searchParams.get("key") || "";
  const why = checkKey(key);
  if (why) return refuse(400, "bad_key", why);
  const bad = mayWrite(env, who, key);
  if (bad) return bad;
  const up = env.MEDIA.resumeMultipartUpload(key, uploadId);
  if (step && /^\d+$/.test(step) && method === "PUT") {
    const n = Number(step);
    const len = Number(request.headers.get("Content-Length") || "-1");
    if (n < 1 || n > 10000) return refuse(400, "bad_part", "part 1 to 10000");
    if (!(len > 0) || len > MAX_PUT_BYTES) return refuse(413, "bad_part_size", "a part is 1 byte to 95 MB (5 MB or more except the last)");
    if (!request.body) return refuse(400, "empty", "no body");
    const part = await up.uploadPart(n, request.body);
    return json({ ok: true, partNumber: part.partNumber, etag: part.etag });
  }
  if (!step && method === "DELETE") {
    await up.abort();
    return json({ ok: true, aborted: uploadId });
  }
  return refuse(404, "no_route", `${method} /api/store/uploads/${rest}`);
}

// Routes under /api/store/. Returns null when the path isn't one of them.
export async function storeApi(request: Request, env: Env, who: Identity, url: URL): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/api/store/")) return null;
  const method = request.method;
  const rest = path.slice("/api/store/".length);
  try {
    if (rest === "shares" || rest.startsWith("shares/")) return await sharesApi(request, env, who, rest); // public links (src/share.ts)
    if (rest === "list" && method === "GET") return await list(env, url);
    if (rest === "status" && method === "GET") return await status(env);
    if (rest === "uploads" || rest.startsWith("uploads/")) return await uploads(request, env, who, url, rest.slice("uploads".length).replace(/^\//, ""));
    if (rest === "quarantine" && method === "POST") {
      if (!isMac(env, who)) return refuse(403, "mac_only", "only the Mac's tool moves objects");
      const b = await readBody(request);
      const key = String(b.key || "");
      const why = checkKey(key);
      if (why) return refuse(400, "bad_key", why);
      if (area(key) === "quarantine" || area(key) === "trash") return refuse(400, "bad_key", "already moved");
      const reason = String(b.reason || "hash mismatch").slice(0, 300);
      const found = String(b.found_sha256 || "").toLowerCase();
      const to = `quarantine/${key}`;
      const ok = await move(env, key, to, { reason, ...(SHA_RE.test(found) ? { found_sha256: found } : {}), quarantined: new Date().toISOString() });
      return ok ? json({ ok: true, key, to }) : refuse(404, "not_found", "no such object");
    }
    if (rest.startsWith("object/")) {
      let key: string;
      try {
        key = decodeURIComponent(rest.slice("object/".length));
      } catch {
        return refuse(400, "bad_key", "key isn't valid URL encoding");
      }
      const why = checkKey(key);
      if (why) return refuse(400, "bad_key", why);
      if (method === "GET" || method === "HEAD") return await getObject(request, env, key, method === "HEAD");
      if (method === "PUT") return await putObject(request, env, who, key);
      if (method === "DELETE") {
        const a = area(key);
        if (a === "trash" || a === "quarantine") return refuse(400, "not_deletable", "trash/ and quarantine/ are emptied only by the creator");
        if (!isMac(env, who)) {
          return refuse(403, "mac_only", "only the Mac's tool removes objects (they go to trash/)");
        }
        const to = `trash/${today()}/${key}`;
        const ok = await move(env, key, to, { trashed: new Date().toISOString(), by: writerOf(who, request) });
        return ok ? json({ ok: true, key, to }) : refuse(404, "not_found", "no such object");
      }
      return refuse(405, "method_not_allowed", method);
    }
    return refuse(404, "no_route", `${method} ${path}`);
  } catch (e) {
    if (e instanceof StoreError) return refuse(e.status, e.code, e.message);
    throw e;
  }
}
