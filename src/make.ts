// The Make tab's routes (#43): cut videos, read-along audio and the creator's spoken beat notes in the private media store.
//
// Everything stays behind Access and this Worker's identity check (index.ts calls in here only after `identify`):
//   PUT  /api/make/media/<sha256>.<mp4|webm|mp3|m4a|ogg>   service: a cut's small copy, a read-along, a cue sound
//   HEAD /api/make/media/<name>                            service: already there?
//   PUT  /api/make/voice/<sha256>.<webm|mp4|m4a|ogg|wav>   the creator: a voice note he held to speak on a beat
//   GET  /api/make/voice/<sha256>.<ext>                    service: the Mac fetches it to transcribe and file it
//   GET  /make-media/<name> and /make-media/voice/<name>   the creator only: plays them, with byte ranges (iPhone Safari
//                                                          seeks a <video> through Range requests)
// Nothing here is public: R2 has no public URL, names are content hashes, and a service token can never play a cut.
//
// The documents themselves go through the normal paths: `make` and `cuts` arrive in the Mac's versioned batch,
// the creator's notes are `cutnotes` documents he writes with PUT /api/docs (an owner collection), and the Mac clears each
// one with the usual ack once it is in the project's notes ledger.

import type { Identity } from "./auth";
import { enqueue, type PushDeps } from "./push";

export const MAKE_MEDIA_RE = /^[a-f0-9]{64}\.(mp4|webm|mp3|m4a|ogg)$/;
export const VOICE_RE = /^[a-f0-9]{64}\.(webm|mp4|m4a|ogg|wav)$/;
const TYPES: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  wav: "audio/wav",
};
export const MAX_MAKE_MEDIA_BYTES = 40 * 1024 * 1024; // a cut's 540-wide copy is kept under 15 MB; room for long ones
export const MAX_VOICE_BYTES = 8 * 1024 * 1024; // a held note is seconds long
const VOICE_PREFIX = "voice/";
const MAKE_PREFIX = "make/";

const HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...HEADERS } });
}
const refuse = (status: number, error: string, message: string) => json({ ok: false, error, message }, status);

async function sha256Hex(buf: ArrayBuffer) {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function putHashed(env: Env, key: string, name: string, request: Request, max: number) {
  const len = Number(request.headers.get("Content-Length") || "0");
  if (len > max) return refuse(413, "bad_media_size", `1 byte to ${max >> 20} MB`);
  const buf = await request.arrayBuffer();
  if (buf.byteLength === 0 || buf.byteLength > max) return refuse(413, "bad_media_size", `1 byte to ${max >> 20} MB`);
  if ((await sha256Hex(buf)) !== name.split(".")[0]) return refuse(400, "hash_mismatch", "the name must be the file's sha256");
  await env.MEDIA.put(key, buf, { httpMetadata: { contentType: TYPES[name.split(".")[1]] } });
  return null;
}

// Routes under /api/make/. Returns null when the path isn't one of them.
export async function makeApi(request: Request, env: Env, who: Identity, path: string): Promise<Response | null> {
  const method = request.method;
  const owner = who.role === "owner";
  const service = who.role === "service";

  const media = path.match(/^\/api\/make\/media\/([^/]+)$/);
  if (media) {
    const name = media[1];
    if (!MAKE_MEDIA_RE.test(name)) return refuse(400, "bad_media_name", "name is <sha256>.<mp4|webm|mp3|m4a|ogg>");
    if (!service) return refuse(403, "service_only", "cut copies and read-alongs come from the Mac");
    if (method === "HEAD" || method === "GET") {
      const head = await env.MEDIA.head(MAKE_PREFIX + name);
      return new Response(null, { status: head ? 200 : 404, headers: HEADERS });
    }
    if (method === "PUT") {
      const bad = await putHashed(env, MAKE_PREFIX + name, name, request, MAX_MAKE_MEDIA_BYTES);
      return bad ?? json({ ok: true, url: `/make-media/${name}` });
    }
    return refuse(405, "method_not_allowed", method);
  }

  const voice = path.match(/^\/api\/make\/voice\/([^/]+)$/);
  if (voice) {
    const name = voice[1];
    if (!VOICE_RE.test(name)) return refuse(400, "bad_voice_name", "name is <sha256>.<webm|mp4|m4a|ogg|wav>");
    if (method === "PUT") {
      if (!owner) return refuse(403, "owner_only", "voice notes are the creator's");
      const bad = await putHashed(env, VOICE_PREFIX + name, name, request, MAX_VOICE_BYTES);
      return bad ?? json({ ok: true, url: `/make-media/voice/${name}` });
    }
    if (method === "GET" || method === "HEAD") {
      // The Mac reads a voice note to transcribe it into the notes ledger. the creator plays his own through /make-media.
      if (!service) return refuse(403, "service_only", "the creator plays his notes at /make-media/voice/");
      const obj = method === "GET" ? await env.MEDIA.get(VOICE_PREFIX + name) : await env.MEDIA.head(VOICE_PREFIX + name);
      if (!obj) return refuse(404, "not_found", "no such voice note");
      return new Response("body" in obj ? (obj as R2ObjectBody).body : null, {
        headers: { ...HEADERS, "Content-Type": obj.httpMetadata?.contentType || "application/octet-stream" },
      });
    }
    return refuse(405, "method_not_allowed", method);
  }

  return path.startsWith("/api/make/") ? refuse(404, "no_route", `${method} ${path}`) : null;
}

// the creator plays a cut, a read-along or his voice note: /make-media/<name> or /make-media/voice/<name>. Owner only (index.ts
// has already refused anyone else). Honours a single byte range, which iPhone Safari needs to play and seek video.
export async function serveMakeMedia(request: Request, env: Env, pathname: string): Promise<Response | null> {
  const m = pathname.match(/^\/make-media\/(voice\/)?([^/]+)$/);
  if (!m) return null;
  const isVoice = !!m[1];
  const name = m[2];
  if (!(isVoice ? VOICE_RE : MAKE_MEDIA_RE).test(name)) return refuse(404, "not_found", "no such media");
  const key = (isVoice ? VOICE_PREFIX : MAKE_PREFIX) + name;
  if (request.method !== "GET" && request.method !== "HEAD") return refuse(405, "method_not_allowed", request.method);
  const head = await env.MEDIA.head(key);
  if (!head) return refuse(404, "not_found", "no such media");
  const size = head.size;
  const base: Record<string, string> = {
    "Content-Type": head.httpMetadata?.contentType || "application/octet-stream",
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    ETag: head.httpEtag,
  };
  const range = parseRange(request.headers.get("Range"), size);
  if (range === "invalid") {
    return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${size}` } });
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: { ...base, "Content-Length": String(size) } });
  }
  if (!range) {
    const obj = await env.MEDIA.get(key);
    if (!obj) return refuse(404, "not_found", "no such media");
    return new Response(obj.body, { status: 200, headers: { ...base, "Content-Length": String(size) } });
  }
  const obj = await env.MEDIA.get(key, { range: { offset: range.start, length: range.end - range.start + 1 } });
  if (!obj) return refuse(404, "not_found", "no such media");
  return new Response(obj.body, {
    status: 206,
    headers: { ...base, "Content-Range": `bytes ${range.start}-${range.end}/${size}`, "Content-Length": String(range.end - range.start + 1) },
  });
}

// One "bytes=a-b", "bytes=a-" or "bytes=-n" range. Multiple ranges are answered with the whole file (null).
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | "invalid" {
  if (!header) return null;
  const m = header.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return null;
  let start: number, end: number;
  if (m[1] === "" && m[2] === "") return "invalid";
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "invalid";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

// The ping hook for #50 (iPhone push). After a Mac batch lands, every new `pings` document with kind "cut_ready"
// is handed here: a new cut is up after the creator's notes, and he should hear about it. Today this only logs; #50
// replaces the body with the Web Push send (keep the signature: env plus the ping documents).
export interface CutReadyPing {
  kind: "cut_ready";
  cut: string; // cuts/<id>
  project: string;
  version: string;
  title?: string;
  rerendered?: string[]; // the beats re-rendered for this round
  at: string;
}

// Each new cut-ready ping becomes one push (#50's queue: quiet hours and grouping apply). The push id is derived from
// the cut, so a ping the queue already holds is never sent twice. A push failure never fails the Mac's batch.
export async function notifyCutReady(env: Env, pings: CutReadyPing[], deps: PushDeps = {}): Promise<void> {
  for (const p of pings) {
    console.log(JSON.stringify({ event: "cut_ready_ping", cut: p.cut, project: p.project, version: p.version, beats: p.rerendered ?? [] }));
    const cut = String(p.cut).replace(/^cuts\//, "");
    const beats = p.rerendered?.length ? ` (${p.rerendered.join(", ")} re-rendered)` : "";
    try {
      await enqueue(env, {
        id: `cut_ready:${cut}`.replace(/[^A-Za-z0-9_.~:@+-]/g, "-").slice(0, 200),
        kind: "cut_ready",
        title: `New cut ready: ${p.title || p.project} ${p.version}`.slice(0, 120),
        body: `Review it beat by beat in Make${beats}.`,
        url: `/#/make?project=${encodeURIComponent(p.project)}`,
      }, "studio:cut-ready", deps);
    } catch (e) {
      console.log(JSON.stringify({ event: "cut_ready_push_failed", cut, error: String(e) }));
    }
  }
}

type BatchWrite = { op: string; collection: string; doc_id: string; body?: unknown };

// Apply a batch and ping for each cut_ready document it brings for the first time. The Mac re-sends the same ping
// document with every sync until the round is reviewed, so a ping already stored is not sent again.
export async function withCutReadyPings<T>(env: Env, writes: BatchWrite[], apply: () => Promise<T>, deps: PushDeps = {}): Promise<T> {
  const candidates = writes.filter(
    (w) => w.op === "set" && w.collection === "pings" && (w.body as { kind?: string })?.kind === "cut_ready",
  );
  if (!candidates.length) return apply();
  const { results } = await env.DB.prepare(
    `SELECT id FROM docs WHERE collection = 'pings' AND deleted = 0 AND id IN (SELECT value FROM json_each(?1))`,
  )
    .bind(JSON.stringify(candidates.map((w) => w.doc_id)))
    .all<{ id: string }>();
  const had = new Set(results.map((r) => r.id));
  const res = await apply();
  const fresh = candidates.filter((w) => !had.has(w.doc_id)).map((w) => w.body as CutReadyPing);
  if (fresh.length) await notifyCutReady(env, fresh, deps);
  return res;
}
