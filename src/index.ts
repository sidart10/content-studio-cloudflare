// Studio: the creator's content app. One Worker serves the app (static files), the Studio API and the media it shows.
// Cloudflare Access protects the whole hostname; this Worker checks the Access identity on every request as well.
//
// Who may do what:
//   owner (the creator's Google login)  open the app, read everything, write his own collections, view media
//   service (Access token)      read data, write versioned batches, append decision-log entries, upload media;
//                               never open the app or view media pages, never write the creator's collections
//                               media store (src/mediastore.ts): read everything, write inbox/; projects/, libraries/
//                               and jobs/ are the Mac's (MEDIA_MAC_CLIENT_IDS when set)

import { identify, fetchAccessCerts, type Identity, type JwksSource } from "./auth";
import {
  ack,
  ApiError,
  appendDecisionLog,
  applyBatch,
  changes,
  freshness,
  getDoc,
  listCollection,
  ownerSet,
  validateBatch,
} from "./store";
import { approve, listApprovals } from "./approvals";
import { makeApi, serveMakeMedia, withCutReadyPings } from "./make";
import * as push from "./push";
import { storeApi } from "./mediastore";
import { purgeShares } from "./share";
import { checkPostQueue } from "./watchdog";

const MEDIA_RE = /^[a-f0-9]{64}\.(jpg|jpeg|png|webp)$/;
const MEDIA_TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
const MAX_BATCH_BYTES = 8 * 1024 * 1024;

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...extra },
  });
}

function refuse(status: number, code: string, message: string) {
  return json({ ok: false, error: code, message }, status);
}

async function readJson(request: Request, max: number): Promise<unknown> {
  const len = Number(request.headers.get("Content-Length") || "0");
  if (len > max) throw new ApiError(413, "too_large");
  const text = await request.text();
  if (text.length > max) throw new ApiError(413, "too_large");
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "bad_json");
  }
}

async function sha256Hex(buf: ArrayBuffer) {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function log(event: string, fields: Record<string, unknown>) {
  console.log(JSON.stringify({ event, ...fields }));
}

export function featuresFor(env: { ENABLE_AGENTS_BOARD?: string }): { agentsBoard: boolean } {
  return { agentsBoard: env.ENABLE_AGENTS_BOARD === "1" };
}

async function api(request: Request, env: Env, who: Identity, url: URL, deps: push.PushDeps = {}): Promise<Response> {
  const path = url.pathname;
  const method = request.method;
  const owner = who.role === "owner";
  const service = who.role === "service";

  if (path === "/api/config" && method === "GET") {
    return json({ features: featuresFor(env as { ENABLE_AGENTS_BOARD?: string }) });
  }

  if (path === "/api/me" && method === "GET") {
    const features = featuresFor(env as { ENABLE_AGENTS_BOARD?: string });
    return json(owner ? { role: "owner", email: who.email, features } : { role: "service", features });
  }

  if (path === "/api/changes" && method === "GET") {
    const since = Math.max(0, Number(url.searchParams.get("since") || "0") | 0);
    const limit = Math.min(2000, Math.max(1, Number(url.searchParams.get("limit") || "1000") | 0));
    const [delta, fresh] = await Promise.all([changes(env.DB, since, limit), freshness(env.DB)]);
    return json({ ...delta, freshness: fresh });
  }

  if (path === "/api/freshness" && method === "GET") return json(await freshness(env.DB));

  if (path.startsWith("/api/make/")) return (await makeApi(request, env, who, path))!; // the Make tab (#43)

  const ackMatch = path.match(/^\/api\/docs\/([^/]+)\/([^/]+)\/ack$/);
  if (ackMatch && method === "POST") {
    if (!service) return refuse(403, "service_only", "machines acknowledge the creator's taps once applied");
    const collection = decodeURIComponent(ackMatch[1]);
    const id = decodeURIComponent(ackMatch[2]);
    const res = await ack(env.DB, collection, id, await readJson(request, 10_000), `service:${who.clientId}`);
    log("ack", { collection, id, deleted: !!(res as { deleted?: boolean }).deleted });
    return json(res);
  }

  const docMatch = path.match(/^\/api\/docs\/([^/]+)(?:\/([^/]+))?$/);
  if (docMatch) {
    const collection = decodeURIComponent(docMatch[1]);
    const id = docMatch[2] ? decodeURIComponent(docMatch[2]) : null;
    if (method === "GET") return json(id ? await getDoc(env.DB, collection, id) : { docs: await listCollection(env.DB, collection) });
    if (method === "PUT" && id) {
      if (!owner) return refuse(403, "owner_only", "only the creator's sign-in writes from the app; machines send batches");
      const body = await readJson(request, 1_000_000);
      const res = await ownerSet(env.DB, collection, id, (body as { body?: unknown })?.body, who.email);
      log("owner_set", { collection, id });
      return json(res);
    }
  }

  // The approval ledger (#40). Only the creator's sign-in creates entries; a service token can only read them.
  if (path === "/api/approvals" && method === "POST") {
    if (!owner) return refuse(403, "owner_only", "only the creator's own tap creates an approval; a service token never can");
    const res = await approve(env.DB, await readJson(request, 20_000), who.email);
    log("approval", { op: (res as { op?: string }).op ?? "add", id: (res as { id?: string }).id ?? (res as { entry?: { id: string } }).entry?.id, repeated: !!(res as { repeated?: boolean }).repeated });
    return json(res);
  }
  if (path === "/api/approvals" && method === "GET") {
    const since = Math.max(0, Number(url.searchParams.get("since") || "0") | 0);
    const limit = Math.min(2000, Math.max(1, Number(url.searchParams.get("limit") || "1000") | 0));
    return json(await listApprovals(env.DB, since, limit));
  }

  if (path === "/api/batches" && method === "POST") {
    if (!service) return refuse(403, "service_only", "batches come from machine writers");
    const batch = validateBatch(await readJson(request, MAX_BATCH_BYTES));
    const res = await withCutReadyPings(env, batch.writes, () => applyBatch(env.DB, batch), deps); // #43 cut-ready ping hook
    log("batch", { writer: batch.writer, version: batch.version, part: batch.part, parts: batch.parts, writes: batch.writes.length });
    return json(res);
  }

  if (path === "/api/decision-log" && method === "POST") {
    if (!service) return refuse(403, "service_only", "sessions append the decision log");
    const body = (await readJson(request, MAX_BATCH_BYTES)) as { writer?: string; entries?: unknown };
    return json(await appendDecisionLog(env.DB, String(body?.writer ?? ""), body?.entries));
  }

  if (path.startsWith("/api/push/")) return pushApi(request, env, who, path, deps);
  if (path.startsWith("/api/store/")) return (await storeApi(request, env, who, url))!; // the media store (content-agent#42)

  const mediaMatch = path.match(/^\/api\/media\/([^/]+)$/);
  if (mediaMatch) {
    const name = mediaMatch[1];
    if (!MEDIA_RE.test(name)) return refuse(400, "bad_media_name", "name is <sha256>.<jpg|png|webp>");
    if (method === "HEAD" || method === "GET") {
      const head = await env.MEDIA.head(name);
      return new Response(null, { status: head ? 200 : 404, headers: SECURITY_HEADERS });
    }
    if (method === "PUT") {
      if (!service) return refuse(403, "service_only", "media comes from machine writers");
      const buf = await request.arrayBuffer();
      if (buf.byteLength === 0 || buf.byteLength > MAX_MEDIA_BYTES) return refuse(413, "bad_media_size", "1 byte to 10 MB");
      if ((await sha256Hex(buf)) !== name.split(".")[0]) return refuse(400, "hash_mismatch", "the name must be the file's sha256");
      const ext = name.split(".")[1];
      await env.MEDIA.put(name, buf, { httpMetadata: { contentType: MEDIA_TYPES[ext] } });
      return json({ ok: true, url: `/media/${name}` });
    }
  }

  return refuse(404, "no_route", `${method} ${path}`);
}

// Push (#50). the creator's devices subscribe from the app; only machine writers ask for a ping; Studio applies quiet hours
// and grouping (src/push.ts).
async function pushApi(request: Request, env: Env, who: Identity, path: string, deps: push.PushDeps): Promise<Response> {
  const method = request.method;
  const owner = who.role === "owner";
  const now = (deps.now ?? Date.now)();
  if (path === "/api/push/key" && method === "GET") return json({ publicKey: push.publicKey(env) });
  if (path === "/api/push/status" && method === "GET") return json(await push.status(env, now));
  if (path === "/api/push/send" && method === "POST") {
    if (who.role !== "service") return refuse(403, "service_only", "pings come from machine writers");
    const res = await push.enqueue(env, await readJson(request, 20_000), `service:${who.clientId}`, deps);
    log("push_send", { id: res.id, status: res.status, held: res.held, delivered: res.delivered });
    return json(res);
  }
  if (path === "/api/push/flush" && method === "POST") {
    if (who.role !== "service") return refuse(403, "service_only", "the cron and machine writers flush");
    return json({ ok: true, ...(await push.flush(env, deps)) });
  }
  if (!owner) return refuse(403, "owner_only", "only the creator's devices subscribe and open notifications");
  if (path === "/api/push/subscriptions") {
    if (method === "GET") return json({ devices: await push.listDevices(env) });
    if (method === "POST") return json(await push.saveSubscription(env, await readJson(request, 10_000), now));
    if (method === "DELETE") return json(await push.removeSubscription(env, await readJson(request, 10_000)));
  }
  if (path === "/api/push/test" && method === "POST") return json(await push.sendTest(env, deps));
  if (path === "/api/push/recent" && method === "GET") return json(await push.recent(env));
  const open = path.match(/^\/api\/push\/notifications\/([^/]+)$/);
  if (open && method === "GET") return json(await push.openNotification(env, decodeURIComponent(open[1]), now));
  return refuse(404, "no_route", `${method} ${path}`);
}

export async function handle(request: Request, env: Env, jwks: JwksSource = fetchAccessCerts, deps: push.PushDeps = {}): Promise<Response> {
  const url = new URL(request.url);
  const who = await identify(request, env, jwks);
  if (!who) {
    log("refused", { path: url.pathname, reason: "no_valid_access_identity" });
    return refuse(403, "forbidden", "Studio opens only for its owner's Cloudflare Access sign-in");
  }
  try {
    if (url.pathname.startsWith("/api/")) return await api(request, env, who, url, deps);
    // Everything else is the app itself, and the media it shows: the creator only.
    if (who.role !== "owner") return refuse(403, "owner_only", "service tokens can write data but cannot open Studio");
    const make = await serveMakeMedia(request, env, url.pathname); // cut copies, read-alongs, voice notes (#43)
    if (make) return make;
    const mediaMatch = url.pathname.match(/^\/media\/([^/]+)$/);
    if (mediaMatch) {
      const name = mediaMatch[1];
      if (!MEDIA_RE.test(name)) return refuse(404, "not_found", "no such media");
      const obj = await env.MEDIA.get(name);
      if (!obj) return refuse(404, "not_found", "no such media");
      return new Response(obj.body, {
        headers: {
          "Content-Type": obj.httpMetadata?.contentType || "application/octet-stream",
          "Cache-Control": "private, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
          ETag: obj.httpEtag,
        },
      });
    }
    if (request.method !== "GET" && request.method !== "HEAD") return refuse(405, "method_not_allowed", request.method);
    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Frame-Options", "DENY");
    headers.set("Cache-Control", "private, no-cache");
    return new Response(res.body, { status: res.status, headers });
  } catch (err) {
    if (err instanceof ApiError) return refuse(err.status, err.code, err.message);
    log("error", { path: url.pathname, message: String(err) });
    return refuse(500, "internal", "something went wrong");
  }
}

export default {
  fetch(request, env) {
    return handle(request, env);
  },
  // Every 5 minutes: send pings that were held for quiet hours or the 30-minute window once they may go.
  // The post-queue watchdog runs first (its ping goes through the same queue), then the flush, one after the other so
  // two flushes never race over the same pending pings.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      checkPostQueue(env)
        .then(
          (r) => r.checked && r.silent && !r.duplicate && log("watchdog_ping", { ping: r.ping }),
          (e) => log("error", { path: "cron:watchdog", message: String(e) }),
        )
        .then(() => push.flush(env))
        .then(
          (r) => r.sent.length && log("push_flush", { sent: r.sent.map((s) => s.id), held: r.held }),
          (e) => log("error", { path: "cron:push_flush", message: String(e) }),
        ),
    );
    ctx.waitUntil(
      purgeShares(env).then(
        (n) => n && log("share_purge", { removed: n }),
        (e) => log("error", { path: "cron:share_purge", message: String(e) }),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
