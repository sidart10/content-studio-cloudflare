// Short-lived public links to one finished master, for a platform that fetches the video by URL (Instagram's
// video_url). content-agent#91: Reels went through treg's 30 MB host as 1 Mb/s 720p copies; Instagram takes up to
// 300 MB from any public URL, so it now fetches the full master from here.
//
// Two halves:
//   Studio (behind Access), service token only:
//     POST   /api/store/shares          {key, minutes?}: a link to projects/*/exports/master/* or jobs/* (mp4, mov,
//                                       jpg, jpeg, png) that exists; minutes 5 to 1440 (default 120)
//                                       -> {token, url, expires_at}
//     DELETE /api/store/shares/<token>  ends it at once (the agent deletes it once Instagram has the video)
//     cron (every 5 minutes)            removes expired share records
//   content-studio-share (a second Worker, wrangler.share.jsonc, NOT behind Access, same R2 bucket):
//     GET|HEAD /v/<token>.<ext>         streams that one object (byte ranges) while the record is live; 404 otherwise
//
// The token is 32 random bytes (256 bits), so the link is unguessable; it names no project or file, carries no
// credential, and dies with its record. Records live at shares/<token>.json, outside the store's areas, so the
// store API never lists or serves them. Only a master that is about to be posted publicly should ever be shared.

import type { Identity } from "./auth";
import { parseRange } from "./mediastore";

export const SHARE_PREFIX = "shares/";
const TOKEN_RE = /^[a-f0-9]{64}$/;
const SHAREABLE = /^(projects\/[^/]+\/exports\/master\/[^/]+|jobs\/[^/]+\/[^/]+)\.(mp4|mov|jpg|jpeg|png)$/;
const DEFAULT_MINUTES = 120;
const MAX_MINUTES = 24 * 60;
const DEFAULT_ORIGIN = "https://studio-share.example.com";

const HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
};

type ShareRecord = { key: string; expires_at: string; created: string; writer: string };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...HEADERS } });
}
const refuse = (status: number, error: string, message: string) => json({ ok: false, error, message }, status);

function newToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function origin(env: Env): string {
  const v = ((env as unknown as Record<string, string | undefined>).SHARE_ORIGIN || "").trim();
  return (v || DEFAULT_ORIGIN).replace(/\/+$/, "");
}

async function record(env: Env, token: string): Promise<ShareRecord | null> {
  if (!TOKEN_RE.test(token)) return null;
  const obj = await env.MEDIA.get(SHARE_PREFIX + token + ".json");
  if (!obj) return null;
  try {
    return (await obj.json()) as ShareRecord;
  } catch {
    return null;
  }
}

const live = (r: ShareRecord, now: number) => Date.parse(r.expires_at) > now;

// /api/store/shares and /api/store/shares/<token> inside Studio. `rest` is the path after /api/store/.
export async function sharesApi(request: Request, env: Env, who: Identity, rest: string, now = Date.now()): Promise<Response> {
  if (who.role !== "service") return refuse(403, "service_only", "share links are made by the posting tool");
  const method = request.method;
  if (rest === "shares" && method === "POST") {
    let b: Record<string, unknown>;
    try {
      b = JSON.parse(await request.text());
    } catch {
      return refuse(400, "bad_json", "body is {key, minutes?}");
    }
    const key = String(b?.key || "");
    if (!SHAREABLE.test(key) || key.split("/").some((p) => p === "" || p === "." || p === "..")) {
      return refuse(400, "not_shareable", "only projects/<p>/exports/master/<file> or jobs/<id>/<file> (mp4, mov, jpg, jpeg, png)");
    }
    const minutes = b.minutes === undefined ? DEFAULT_MINUTES : Number(b.minutes);
    if (!Number.isFinite(minutes) || minutes < 5 || minutes > MAX_MINUTES) return refuse(400, "bad_minutes", "minutes is 5 to 1440");
    const head = await env.MEDIA.head(key);
    if (!head) return refuse(404, "not_found", "no such object; upload it first");
    const token = newToken();
    const ext = key.split(".").pop()!.toLowerCase();
    const rec: ShareRecord = {
      key,
      expires_at: new Date(now + minutes * 60_000).toISOString(),
      created: new Date(now).toISOString(),
      writer: who.clientId,
    };
    await env.MEDIA.put(SHARE_PREFIX + token + ".json", JSON.stringify(rec), { httpMetadata: { contentType: "application/json" } });
    return json({ ok: true, token, url: `${origin(env)}/v/${token}.${ext}`, key, size: head.size, expires_at: rec.expires_at });
  }
  const m = rest.match(/^shares\/([a-f0-9]{64})$/);
  if (m && method === "DELETE") {
    await env.MEDIA.delete(SHARE_PREFIX + m[1] + ".json");
    return json({ ok: true, deleted: m[1] });
  }
  return refuse(404, "no_route", `${method} /api/store/${rest}`);
}

// Cron: drop expired records (the link already 404s; this keeps the prefix small).
export async function purgeShares(env: Env, now = Date.now()): Promise<number> {
  let cursor: string | undefined;
  let removed = 0;
  do {
    const res = await env.MEDIA.list({ prefix: SHARE_PREFIX, limit: 1000, cursor });
    for (const o of res.objects) {
      const token = o.key.slice(SHARE_PREFIX.length).replace(/\.json$/, "");
      const r = await record(env, token);
      if (!r || !live(r, now)) {
        await env.MEDIA.delete(o.key);
        removed++;
      }
    }
    cursor = res.truncated ? res.cursor : undefined;
  } while (cursor);
  return removed;
}

// The public half: content-studio-share's whole fetch handler.
export async function serveShare(request: Request, env: Env, now = Date.now()): Promise<Response> {
  const url = new URL(request.url);
  const notFound = () => new Response("not found", { status: 404, headers: HEADERS });
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { ...HEADERS, Allow: "GET, HEAD" } });
  const m = url.pathname.match(/^\/v\/([a-f0-9]{64})\.(mp4|mov|jpg|jpeg|png)$/);
  if (!m) return notFound();
  const rec = await record(env, m[1]);
  if (!rec || !live(rec, now) || rec.key.split(".").pop()!.toLowerCase() !== m[2]) return notFound();
  const head = await env.MEDIA.head(rec.key);
  if (!head) return notFound();
  const base: Record<string, string> = {
    ...HEADERS,
    "Content-Type": head.httpMetadata?.contentType || "application/octet-stream",
    "Accept-Ranges": "bytes",
    ETag: head.httpEtag,
  };
  if (request.method === "HEAD") return new Response(null, { status: 200, headers: { ...base, "Content-Length": String(head.size) } });
  const range = parseRange(request.headers.get("Range"), head.size);
  if (range === "bad") return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${head.size}` } });
  const obj = await env.MEDIA.get(rec.key, range ? { range } : undefined);
  if (!obj) return notFound();
  if (range) {
    return new Response(obj.body, {
      status: 206,
      headers: { ...base, "Content-Length": String(range.length), "Content-Range": `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}` },
    });
  }
  return new Response(obj.body, { status: 200, headers: { ...base, "Content-Length": String(head.size) } });
}
