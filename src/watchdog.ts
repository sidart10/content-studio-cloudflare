// Post-queue watchdog (posting-reliability plan, phase 4). The hourly post queue on the Mac checks in as writer
// `post-queue` (studio_api heartbeat). When Claude can't run it (billing, sign-in, the Mac asleep), nothing on the
// Mac can say so, so the Worker's 5-minute cron does: if the post queue has been silent for over 2 hours while it
// should be running, the creator's phone gets one ping per silence. The ping id carries the last check-in, so the next cron
// run finds it already queued (INSERT OR IGNORE) and a new ping only goes after the queue checks in and stops again.
//
// The threshold is fixed here, not read from the writer row: the row's max_silence_s drives the app's red "out of
// date" banner, which must stay calm overnight while the queue is meant to be off.

import { creatorTz, enqueue, pacificClock, TZ, type PushDeps } from "./push";

export const WATCHED_WRITER = "post-queue";
export const SILENCE_MS = 2 * 60 * 60 * 1000;
// The queue runs hourly from about 07:00 to 23:30 Pacific; by 09:10 the morning runs should have checked in.
export const WATCH_FROM_MIN = 9 * 60 + 10;
export const WATCH_UNTIL_MIN = 23 * 60 + 30;

/** "3:13 pm" today, or "Tue 11:02 pm" on another day, on the creator's clock. */
export function sinceLabel(lastSeen: number, now: number, tz = TZ): string {
  const day = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true })
    .format(new Date(lastSeen))
    .replace(/\s*([AP])M$/i, (_m, ap: string) => ` ${ap.toLowerCase()}m`);
  if (day(lastSeen) === day(now)) return time;
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(new Date(lastSeen));
  return `${wd} ${time}`;
}

export async function checkPostQueue(env: Env, deps: PushDeps = {}) {
  const now = (deps.now ?? Date.now)();
  const tz = creatorTz(env as { CREATOR_TIMEZONE?: string });
  const { hour, minute } = pacificClock(now, tz);
  const m = hour * 60 + minute;
  if (m < WATCH_FROM_MIN || m >= WATCH_UNTIL_MIN) return { checked: false as const, reason: "off_hours" };
  const row = await env.DB.prepare(`SELECT last_seen FROM writers WHERE writer = ?1`)
    .bind(WATCHED_WRITER)
    .first<{ last_seen: string }>();
  if (!row) return { checked: false as const, reason: "no_writer" };
  const last = Date.parse(row.last_seen);
  if (!Number.isFinite(last) || now - last <= SILENCE_MS) return { checked: true as const, silent: false };
  const res = await enqueue(
    env,
    {
      id: `broke:${WATCHED_WRITER}:${new Date(last).toISOString()}`,
      kind: "broke",
      title: `Post queue hasn't run since ${sinceLabel(last, now, tz)}`,
      body: "Scheduled posts are not going out. Check the Claude app (billing, sign-in) on the Mac.",
      url: "/#calendar",
    },
    "studio:watchdog",
    deps,
  );
  return { checked: true as const, silent: true, ping: res.id as string, duplicate: res.duplicate as boolean };
}
