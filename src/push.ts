// Pings to the creator's phone (#50, spec #36 "Pings"). Writers ask for a ping; Studio decides when it goes:
//
//   quiet hours   22:00-08:00 America/Los_Angeles: held until 08:00, except a scheduled post that failed within the
//                 hour before it was due (kind post_failed, due_at no more than 60 min after the failure). That one
//                 goes at once, whatever the hour or the grouping.
//   grouping      at most one notification per 30 minutes. Pings that arrive inside the window wait, and the next
//                 notification carries all of them ("3 things need you").
//   a tap         opens /?ping=<notification id>, which shows the pings in it, each with a link to its card.
//
// The push payload carries an id, a title and the URL only; the details stay behind Access in D1.

import { ApiError, NAME_RE } from "./store";
import { pushRequest, vapidConfigured, type Subscription, type VapidKeys } from "./webpush";

export const QUIET_START_H = 22;
export const QUIET_END_H = 8;
export const GROUP_WINDOW_MS = 30 * 60 * 1000;
export const FAILED_POST_WINDOW_MS = 60 * 60 * 1000;
export const FAILED_POST_LATE_MS = 15 * 60 * 1000;
export const TZ = "Etc/UTC";
export function creatorTz(env?: { CREATOR_TIMEZONE?: string }): string {
  return (env?.CREATOR_TIMEZONE || "").trim() || TZ;
}

const KIND_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const MAX_TITLE = 120;
const MAX_BODY = 2000;
// Only real push services: the Worker never posts to an address a caller made up.
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

export interface PushDeps {
  now?: () => number;
  deliver?: (req: Request) => Promise<Response>;
}

type PushEnv = Pick<Env, "DB"> & { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string; CREATOR_TIMEZONE?: string };

const iso = (ms: number) => new Date(ms).toISOString();

/** The hour (0-23) and minute on the creator's clock. */
export function pacificClock(ms: number, tz = TZ): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return { hour: get("hour") % 24, minute: get("minute") };
}

export function inQuietHours(ms: number, tz = TZ): boolean {
  const { hour } = pacificClock(ms, tz);
  return hour >= QUIET_START_H || hour < QUIET_END_H;
}

/** When quiet hours end next (08:00 Pacific), to the minute. */
export function quietEndsAt(ms: number, tz = TZ): number {
  let t = Math.ceil(ms / 60000) * 60000;
  for (let i = 0; i < 24 * 60 && inQuietHours(t, tz); i++) t += 60000;
  return t;
}

/** The failed-post exception: the post failed within the hour before it was due (or at its slot, up to
 * FAILED_POST_LATE_MS after it, since the posting attempt itself runs at the due time). */
export function isUrgentFailedPost(kind: string, dueAt: string | null | undefined, failedAt: number): boolean {
  if (kind !== "post_failed" || !dueAt) return false;
  const lead = Date.parse(dueAt) - failedAt;
  return Number.isFinite(lead) && lead <= FAILED_POST_WINDOW_MS && lead >= -FAILED_POST_LATE_MS;
}

function cleanUrl(u: unknown): string | null {
  if (u === undefined || u === null || u === "") return null;
  if (typeof u !== "string" || !u.startsWith("/") || u.startsWith("//") || u.length > 500 || /[\s\\]/.test(u)) {
    throw new ApiError(400, "bad_url", "url is a path inside Studio, like /#calendar");
  }
  return u;
}

function str(v: unknown, max: number, code: string, required = false): string | null {
  if (v === undefined || v === null || v === "") {
    if (required) throw new ApiError(400, code);
    return null;
  }
  if (typeof v !== "string") throw new ApiError(400, code);
  const s = v.trim();
  if (!s && required) throw new ApiError(400, code);
  return s.slice(0, max);
}

export interface PingInput {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  url: string | null;
  due_at: string | null;
}

export function validatePing(input: unknown): PingInput {
  if (!input || typeof input !== "object") throw new ApiError(400, "bad_ping", "a ping is a JSON object");
  const p = input as Record<string, unknown>;
  if (typeof p.id !== "string" || !NAME_RE.test(p.id)) throw new ApiError(400, "bad_ping_id", "id: letters, digits and _-.~:@+, at most 200");
  if (typeof p.kind !== "string" || !KIND_RE.test(p.kind)) throw new ApiError(400, "bad_kind");
  const due = str(p.due_at, 40, "bad_due_at");
  if (due && !Number.isFinite(Date.parse(due))) throw new ApiError(400, "bad_due_at", "due_at is an ISO time");
  if (p.kind === "post_failed" && !due) throw new ApiError(400, "bad_due_at", "a failed post says when it was due");
  return {
    id: p.id,
    kind: p.kind,
    title: str(p.title, MAX_TITLE, "bad_title", true)!,
    body: str(p.body, MAX_BODY, "bad_body"),
    url: cleanUrl(p.url),
    due_at: due ? iso(Date.parse(due)) : null,
  };
}

export function validateSubscription(input: unknown): Subscription & { device: string } {
  const b = (input ?? {}) as Record<string, any>;
  const s = b.subscription ?? b;
  const endpoint = typeof s?.endpoint === "string" ? s.endpoint : "";
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ApiError(400, "bad_endpoint");
  }
  if (url.protocol !== "https:" || !PUSH_HOSTS.some((re) => re.test(url.hostname)) || endpoint.length > 1000) {
    throw new ApiError(400, "bad_endpoint", "not a known push service");
  }
  const p256dh = s?.keys?.p256dh, auth = s?.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string" || !/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,24}$/.test(auth)) {
    throw new ApiError(400, "bad_keys");
  }
  const device = typeof b.device === "string" && b.device.trim() ? b.device.trim().slice(0, 60) : "device";
  return { endpoint, p256dh, auth, device };
}

function vapid(env: PushEnv): VapidKeys | null {
  const keys = { publicKey: (env.VAPID_PUBLIC_KEY || "").trim(), privateKey: (env.VAPID_PRIVATE_KEY || "").trim() };
  return vapidConfigured(keys) ? keys : null;
}

export function publicKey(env: PushEnv): string {
  const k = vapid(env);
  if (!k) throw new ApiError(503, "push_not_configured", "VAPID keys are not set on this Worker");
  return k.publicKey;
}

export async function saveSubscription(env: PushEnv, input: unknown, now: number) {
  const s = validateSubscription(input);
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, device, created_at, failures) VALUES (?1, ?2, ?3, ?4, ?5, 0)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device, failures = 0, last_error = NULL`,
  )
    .bind(s.endpoint, s.p256dh, s.auth, s.device, iso(now))
    .run();
  return { ok: true, device: s.device };
}

export async function removeSubscription(env: PushEnv, input: unknown) {
  const endpoint = (input as { endpoint?: unknown })?.endpoint;
  if (typeof endpoint !== "string") throw new ApiError(400, "bad_endpoint");
  const r = await env.DB.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?1`).bind(endpoint).run();
  return { ok: true, removed: r.meta.changes ?? 0 };
}

export async function listDevices(env: PushEnv) {
  const { results } = await env.DB.prepare(
    `SELECT endpoint, device, created_at, last_ok_at, last_error, failures FROM push_subscriptions ORDER BY created_at`,
  ).all<{ endpoint: string; device: string; created_at: string; last_ok_at: string | null; last_error: string | null; failures: number }>();
  // The endpoint is a capability URL: show its host and tail only.
  return results.map((r) => ({ ...r, endpoint: undefined, service: new URL(r.endpoint).hostname, tail: r.endpoint.slice(-8) }));
}

interface PingRow {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  url: string | null;
  due_at: string | null;
  urgent: number;
  created_at: string;
  status: string;
  notification_id: string | null;
  sent_at: string | null;
}

async function lastSentAt(env: PushEnv): Promise<number | null> {
  const r = await env.DB.prepare(`SELECT MAX(sent_at) AS t FROM push_notifications WHERE delivered > 0`).first<{ t: string | null }>();
  return r?.t ? Date.parse(r.t) : null;
}

/** When held pings may next go out, and why they are held now (null when they may go now). */
export async function gate(env: PushEnv, now: number): Promise<{ hold: null | "quiet_hours" | "grouping"; next_at: number }> {
  const tz = creatorTz(env);
  if (inQuietHours(now, tz)) return { hold: "quiet_hours", next_at: quietEndsAt(now, tz) };
  const last = await lastSentAt(env);
  if (last !== null && now - last < GROUP_WINDOW_MS) {
    const next = last + GROUP_WINDOW_MS;
    return { hold: "grouping", next_at: inQuietHours(next, tz) ? quietEndsAt(next, tz) : next };
  }
  return { hold: null, next_at: now };
}

/** Stores a ping (once per id) and sends whatever may go now. */
export async function enqueue(env: PushEnv, input: unknown, writer: string, deps: PushDeps = {}) {
  const now = (deps.now ?? Date.now)();
  const p = validatePing(input);
  const urgent = isUrgentFailedPost(p.kind, p.due_at, now) ? 1 : 0;
  const ins = await env.DB.prepare(
    `INSERT OR IGNORE INTO push_pings (id, kind, title, body, url, due_at, urgent, writer, created_at, status)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending')`,
  )
    .bind(p.id, p.kind, p.title, p.body, p.url, p.due_at, urgent, writer, iso(now))
    .run();
  const duplicate = (ins.meta.changes ?? 0) === 0;
  if (!duplicate) await flush(env, deps);
  const row = await env.DB.prepare(`SELECT status, notification_id, sent_at, urgent FROM push_pings WHERE id = ?1`)
    .bind(p.id)
    .first<{ status: string; notification_id: string | null; sent_at: string | null; urgent: number }>();
  const out: Record<string, unknown> = { ok: true, id: p.id, duplicate, status: row?.status, urgent: !!row?.urgent };
  if (row?.status === "sent" || row?.status === "no_device") {
    const n = await env.DB.prepare(`SELECT delivered FROM push_notifications WHERE id = ?1`).bind(row.notification_id).first<{ delivered: number }>();
    Object.assign(out, { notification: row.notification_id, sent_at: row.sent_at, delivered: n?.delivered ?? 0 });
  } else if (row?.status === "pending") {
    const g = await gate(env, now);
    Object.assign(out, { held: g.hold, next_at: iso(g.next_at) });
  }
  return out;
}

function compose(pings: PingRow[], id: string) {
  const url = `/?ping=${encodeURIComponent(id)}`;
  if (pings.length === 1) return { title: pings[0].title, body: null as string | null, url };
  const title = `${pings.length} things need you`;
  const body = pings.slice(0, 4).map((p) => p.title).join(" · ") + (pings.length > 4 ? ` · and ${pings.length - 4} more` : "");
  return { title, body, url };
}

async function devices(env: PushEnv): Promise<(Subscription & { device: string })[]> {
  const { results } = await env.DB.prepare(`SELECT endpoint, p256dh, auth, device FROM push_subscriptions`).all<Subscription & { device: string }>();
  return results;
}

/** Sends one notification to every device. Gone subscriptions (404/410) are removed. Returns how many took it. */
async function sendToDevices(env: PushEnv, payload: Record<string, unknown>, urgent: boolean, deps: PushDeps): Promise<number> {
  const keys = vapid(env);
  if (!keys) throw new ApiError(503, "push_not_configured", "VAPID keys are not set on this Worker");
  const subject = (env.VAPID_SUBJECT || "").trim() || "https://studio.example.com";
  const deliver = deps.deliver ?? ((r: Request) => fetch(r));
  const now = iso((deps.now ?? Date.now)());
  let ok = 0;
  for (const d of await devices(env)) {
    let status = 0, error = "";
    try {
      const res = await deliver(await pushRequest(d, payload, keys, subject, { urgency: urgent ? "high" : "normal", ttl: urgent ? 3600 : 24 * 3600 }));
      status = res.status;
      if (!res.ok) error = `HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`;
    } catch (e) {
      error = String(e).slice(0, 200);
    }
    if (status >= 200 && status < 300) {
      ok++;
      await env.DB.prepare(`UPDATE push_subscriptions SET last_ok_at = ?2, failures = 0, last_error = NULL WHERE endpoint = ?1`).bind(d.endpoint, now).run();
    } else if (status === 404 || status === 410) {
      await env.DB.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?1`).bind(d.endpoint).run();
    } else {
      await env.DB.prepare(`UPDATE push_subscriptions SET failures = failures + 1, last_error = ?2 WHERE endpoint = ?1`).bind(d.endpoint, error).run();
    }
    console.log(JSON.stringify({ event: "push_delivery", device: d.device, status, error: error || undefined }));
  }
  return ok;
}

async function sendGroup(env: PushEnv, pings: PingRow[], urgent: boolean, deps: PushDeps) {
  const now = (deps.now ?? Date.now)();
  const id = `n-${now.toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  const msg = compose(pings, id);
  const delivered = await sendToDevices(env, { id, title: msg.title, body: msg.body, url: msg.url }, urgent, deps);
  const ids = pings.map((p) => p.id);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO push_notifications (id, title, body, url, pings, urgent, sent_at, delivered) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    ).bind(id, msg.title, msg.body, msg.url, JSON.stringify(ids), urgent ? 1 : 0, iso(now), delivered),
    env.DB.prepare(
      `UPDATE push_pings SET status = ?1, notification_id = ?2, sent_at = ?3 WHERE id IN (SELECT value FROM json_each(?4))`,
    ).bind(delivered > 0 ? "sent" : "no_device", id, iso(now), JSON.stringify(ids)),
  ]);
  return { id, delivered, pings: ids };
}

/** Sends what may go now: urgent failed posts at once, the rest grouped when quiet hours and the window allow. */
export async function flush(env: PushEnv, deps: PushDeps = {}) {
  const now = (deps.now ?? Date.now)();
  const { results } = await env.DB.prepare(`SELECT * FROM push_pings WHERE status = 'pending' ORDER BY created_at, id`).all<PingRow>();
  const sent: { id: string; delivered: number; pings: string[] }[] = [];
  if (!results.length) return { sent, held: 0 };
  const urgent = results.filter((p) => p.urgent);
  const rest = results.filter((p) => !p.urgent);
  let held = rest.length;
  if (urgent.length) {
    // A failed post goes at once. Outside quiet hours the other waiting pings ride along in the same notification,
    // so it is still one notification.
    const ride = inQuietHours(now, creatorTz(env)) ? [] : rest;
    sent.push(await sendGroup(env, [...urgent, ...ride], true, deps));
    held -= ride.length;
  } else if (rest.length && !(await gate(env, now)).hold) {
    sent.push(await sendGroup(env, rest, false, deps));
    held = 0;
  }
  return { sent, held };
}

/** A test notification to every device, outside the rules, so the creator can check it works. Not counted for grouping. */
export async function sendTest(env: PushEnv, deps: PushDeps = {}) {
  const delivered = await sendToDevices(env, { id: "test", title: "Studio notifications are on", body: "This is a test.", url: "/" }, false, deps);
  return { ok: true, delivered };
}

/** What a tap opens: the notification and the pings in it. Marks it opened. */
export async function openNotification(env: PushEnv, id: string, now: number) {
  const n = await env.DB.prepare(`SELECT * FROM push_notifications WHERE id = ?1`).bind(id).first<{
    id: string; title: string; body: string | null; pings: string; urgent: number; sent_at: string; opened_at: string | null;
  }>();
  if (!n) throw new ApiError(404, "not_found", "no such notification");
  if (!n.opened_at) await env.DB.prepare(`UPDATE push_notifications SET opened_at = ?2 WHERE id = ?1`).bind(id, iso(now)).run();
  const { results } = await env.DB.prepare(
    `SELECT id, kind, title, body, url, due_at, created_at FROM push_pings WHERE id IN (SELECT value FROM json_each(?1)) ORDER BY created_at`,
  )
    .bind(n.pings)
    .all();
  return { id: n.id, title: n.title, sent_at: n.sent_at, urgent: !!n.urgent, pings: results };
}

// The last few days' pings, newest first, with the notification each went out in: the app's Notifications screen, so
// a grouped notification never loses the pings the creator didn't tap first (2026-11-28).
export async function recent(env: PushEnv, limit = 60) {
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.kind, p.title, p.body, p.url, p.due_at, p.created_at, p.sent_at, p.notification_id, n.opened_at
       FROM push_pings p LEFT JOIN push_notifications n ON n.id = p.notification_id
      WHERE p.status = 'sent' ORDER BY p.sent_at DESC, p.created_at DESC LIMIT ?1`,
  ).bind(Math.max(1, Math.min(200, limit))).all();
  return { pings: results };
}

export async function status(env: PushEnv, now: number) {
  const [pending, last, devs, g] = await Promise.all([
    env.DB.prepare(`SELECT id, kind, title, created_at FROM push_pings WHERE status = 'pending' ORDER BY created_at`).all(),
    env.DB.prepare(`SELECT id, title, sent_at, delivered, opened_at FROM push_notifications ORDER BY sent_at DESC LIMIT 5`).all(),
    listDevices(env),
    gate(env, now),
  ]);
  return {
    configured: !!vapid(env),
    devices: devs,
    pending: pending.results,
    held: pending.results.length ? g.hold : null,
    next_at: pending.results.length ? iso(g.next_at) : null,
    recent: last.results,
    quiet_hours: `${QUIET_START_H}:00-0${QUIET_END_H}:00 ${creatorTz(env)}`,
  };
}
