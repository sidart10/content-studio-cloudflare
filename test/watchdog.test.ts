// The post-queue watchdog against the real local D1 and push queue. Clock and delivery are injected.
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { b64urlEncode } from "../src/webpush";
import { saveSubscription } from "../src/push";
import { checkPostQueue, sinceLabel } from "../src/watchdog";

// Pacific times in December 2026 (PST, UTC-8).
const PT = (s: string) => Date.parse(`${s}-08:00`);

let wenv: Env;
let clock: number;
let delivered: string[];
const deps = {
  now: () => clock,
  deliver: async (req: Request) => {
    delivered.push(req.url);
    return new Response(null, { status: 201 });
  },
};

async function heartbeat(at: number) {
  await env.DB.prepare(
    `INSERT INTO writers (writer, last_version, last_seen, max_silence_s, last_batch) VALUES ('post-queue', ?1, ?2, 32400, '{}')
     ON CONFLICT (writer) DO UPDATE SET last_seen = excluded.last_seen, last_version = excluded.last_version`,
  )
    .bind(at, new Date(at).toISOString())
    .run();
}

const pings = async () =>
  (await env.DB.prepare(`SELECT id, kind, title, body, status FROM push_pings ORDER BY created_at`).all<any>()).results;

beforeAll(async () => {
  const v = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", v.publicKey)) as ArrayBuffer);
  wenv = {
    ...env,
    VAPID_PUBLIC_KEY: b64urlEncode(pub),
    VAPID_PRIVATE_KEY: ((await crypto.subtle.exportKey("jwk", v.privateKey)) as JsonWebKey).d!,
  } as Env;
});

beforeEach(async () => {
  await env.DB.batch(
    ["push_subscriptions", "push_pings", "push_notifications"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)).concat(
      env.DB.prepare(`DELETE FROM writers WHERE writer = 'post-queue'`),
    ),
  );
  delivered = [];
  clock = PT("2026-12-10T14:00:00");
  const keys = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const p256dh = b64urlEncode(new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer));
  const auth = b64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
  await saveSubscription(wenv, { subscription: { endpoint: `https://web.push.apple.com/QGuRvZ${crypto.randomUUID().replace(/-/g, "")}`, keys: { p256dh, auth } }, device: "iPhone" }, clock);
});

describe("post-queue watchdog", () => {
  it("pings once when the queue has been silent 3 hours at 14:00 PT, and not again 5 minutes later", async () => {
    await heartbeat(PT("2026-12-10T11:00:00"));
    const r = await checkPostQueue(wenv, deps);
    expect(r).toMatchObject({ checked: true, silent: true, duplicate: false });
    let rows = await pings();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "broke:post-queue:2026-12-10T19:00:00.000Z",
      kind: "broke",
      title: "Post queue hasn't run since 11:00 am",
      body: "Scheduled posts are not going out. Check the Claude app (billing, sign-in) on the Mac.",
      status: "sent",
    });
    expect(delivered).toHaveLength(1);

    clock += 5 * 60 * 1000;
    const again = await checkPostQueue(wenv, deps);
    expect(again).toMatchObject({ silent: true, duplicate: true });
    rows = await pings();
    expect(rows).toHaveLength(1);
    expect(delivered).toHaveLength(1);
  });

  it("pings again for a new silence after the queue checked in", async () => {
    await heartbeat(PT("2026-12-10T09:00:00"));
    await checkPostQueue(wenv, deps);
    await heartbeat(PT("2026-12-10T11:30:00"));
    clock = PT("2026-12-10T14:00:00");
    await checkPostQueue(wenv, deps);
    expect((await pings()).map((p) => p.id)).toEqual([
      "broke:post-queue:2026-12-10T17:00:00.000Z",
      "broke:post-queue:2026-12-10T19:30:00.000Z",
    ]);
  });

  it("stays quiet at 01:00 PT and before 09:10, when the queue is off or just starting", async () => {
    await heartbeat(PT("2026-12-09T23:20:00"));
    for (const t of ["2026-12-10T01:00:00", "2026-12-10T08:00:00", "2026-12-10T09:05:00", "2026-12-10T23:35:00"]) {
      clock = PT(t);
      expect(await checkPostQueue(wenv, deps)).toMatchObject({ checked: false, reason: "off_hours" });
    }
    expect(await pings()).toHaveLength(0);
  });

  it("stays quiet after a fresh heartbeat", async () => {
    await heartbeat(PT("2026-12-10T13:10:00"));
    expect(await checkPostQueue(wenv, deps)).toMatchObject({ checked: true, silent: false });
    expect(await pings()).toHaveLength(0);
  });

  it("does nothing when the post queue has never checked in", async () => {
    expect(await checkPostQueue(wenv, deps)).toMatchObject({ checked: false, reason: "no_writer" });
    expect(await pings()).toHaveLength(0);
  });

  it("names the day when the last run was not today", () => {
    expect(sinceLabel(PT("2026-12-09T23:02:00"), PT("2026-12-10T10:00:00"), "America/Los_Angeles")).toBe("Wed 11:02 pm");
    expect(sinceLabel(PT("2026-12-10T15:13:00"), PT("2026-12-10T18:00:00"), "America/Los_Angeles")).toBe("3:13 pm");
  });
});
