// Push (#50) through the Worker's fetch handler in Cloudflare's local runner. The test plays the push service: it
// decrypts what Studio sends with the device's own keys and checks the VAPID signature, so a pass means a real push
// service would accept it too. Clock and delivery are injected; everything else is the real Worker and D1.
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import type { Jwk, JwksSource } from "../src/auth";
import { b64urlDecode, b64urlEncode } from "../src/webpush";
import { inQuietHours, isUrgentFailedPost, quietEndsAt } from "../src/push";

const TEAM = "studio-test.cloudflareaccess.com";
const AUD = "test-aud";
const OWNER = { email: ["owner", "example.test"].join("@"), sub: "owner" };
const MAC = { common_name: "mac-sync-token.access", sub: "" };
const enc = new TextEncoder();

let access: CryptoKeyPair;
let jwk: Jwk;
const jwks: JwksSource = async () => ({ keys: [jwk] });
let vapid: { VAPID_PUBLIC_KEY: string; VAPID_PRIVATE_KEY: string };
let vapidVerify: CryptoKey;

async function sign(claims: Record<string, unknown>) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64urlEncode(enc.encode(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" })));
  const body = b64urlEncode(enc.encode(JSON.stringify({ iss: `https://${TEAM}`, aud: [AUD], iat: now, nbf: now, exp: now + 3600, ...claims })));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", access.privateKey, enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64urlEncode(sig)}`;
}

// A device: its ECDH keys and auth secret, and the subscription it would hand Studio.
async function makeDevice(host = "web.push.apple.com") {
  const keys = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const endpoint = `https://${host}/QGuRvZ${crypto.randomUUID().replace(/-/g, "")}`;
  return { keys, pub, auth, endpoint, subscription: { endpoint, keys: { p256dh: b64urlEncode(pub), auth: b64urlEncode(auth) } } };
}
type Device = Awaited<ReturnType<typeof makeDevice>>;

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, n: number) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, n * 8));
}
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

// What the device does with a push: RFC 8291 decryption with its private key.
async function decrypt(dev: Device, body: Uint8Array) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPub = body.slice(21, 21 + idlen);
  const ct = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey } as unknown as SubtleCryptoDeriveKeyAlgorithm, dev.keys.privateKey, 256));
  const ikm = await hkdf(dev.auth, ecdh, cat(enc.encode("WebPush: info\0"), dev.pub, asPub), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ct));
  let end = plain.length - 1;
  while (end > 0 && plain[end] === 0) end--;
  expect(plain[end]).toBe(2); // last-record delimiter
  return JSON.parse(new TextDecoder().decode(plain.slice(0, end)));
}

interface Sent { endpoint: string; headers: Headers; body: Uint8Array }
let sent: Sent[];
let reply: (endpoint: string) => number;
let clock: number;
const deps = {
  now: () => clock,
  deliver: async (req: Request) => {
    sent.push({ endpoint: req.url, headers: req.headers, body: new Uint8Array(await req.arrayBuffer()) });
    return new Response(null, { status: reply(req.url) });
  },
};

async function call(method: string, path: string, as: Record<string, unknown> | null, body?: unknown, envOverride: Record<string, unknown> = vapid) {
  const headers = new Headers();
  if (as) headers.set("Cf-Access-Jwt-Assertion", await sign(as));
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const req = new Request(`https://studio.example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return handle(req, { ...env, ...envOverride } as Env, jwks, deps);
}
const ping = async (p: Record<string, unknown>) => (await call("POST", "/api/push/send", MAC, p)).json() as Promise<any>;
const subscribe = async (dev: Device) => call("POST", "/api/push/subscriptions", OWNER, { subscription: dev.subscription, device: "iPhone (Home Screen)" });

// Pacific times in November 2026 (PST, UTC-8).
const PT = (s: string) => Date.parse(`${s}-08:00`);

beforeAll(async () => {
  access = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  jwk = { ...((await crypto.subtle.exportKey("jwk", access.publicKey)) as JsonWebKey), kid: "k1" };
  const v = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", v.publicKey)) as ArrayBuffer);
  vapid = { VAPID_PUBLIC_KEY: b64urlEncode(pub), VAPID_PRIVATE_KEY: ((await crypto.subtle.exportKey("jwk", v.privateKey)) as JsonWebKey).d! };
  vapidVerify = v.publicKey;
});

beforeEach(async () => {
  await env.DB.batch(["push_subscriptions", "push_pings", "push_notifications"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  sent = [];
  reply = () => 201;
  clock = PT("2026-11-23T10:00:00");
});

describe("the app installs and registers for push", () => {
  it("serves the service worker and the push script to the creator, never to a service token", async () => {
    for (const path of ["/sw.js", "/studio-push.js"]) {
      expect((await call("GET", path, OWNER)).status).toBe(200);
      expect((await call("GET", path, MAC)).status).toBe(403);
    }
    const html = await (await call("GET", "/", OWNER)).text();
    expect(html).toContain("/studio-push.js");
    expect(html).toContain('name="apple-mobile-web-app-capable"');
  });

  it("gives the app the public key, and says so plainly when keys are missing", async () => {
    const r = await call("GET", "/api/push/key", OWNER);
    expect(((await r.json()) as any).publicKey).toBe(vapid.VAPID_PUBLIC_KEY);
    const none = await call("GET", "/api/push/key", OWNER, undefined, { VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" });
    expect(none.status).toBe(503);
  });

  it("saves the creator's device once, refuses machines and made-up push hosts", async () => {
    const dev = await makeDevice();
    expect((await subscribe(dev)).status).toBe(200);
    expect((await subscribe(dev)).status).toBe(200);
    const list = (await (await call("GET", "/api/push/subscriptions", OWNER)).json()) as any;
    expect(list.devices).toHaveLength(1);
    expect(list.devices[0]).toMatchObject({ device: "iPhone (Home Screen)", service: "web.push.apple.com" });
    expect(JSON.stringify(list)).not.toContain(dev.endpoint);
    expect((await call("POST", "/api/push/subscriptions", MAC, { subscription: dev.subscription })).status).toBe(403);
    const evil = await makeDevice("attacker.example.com");
    expect((await call("POST", "/api/push/subscriptions", OWNER, { subscription: evil.subscription })).status).toBe(400);
  });
});

describe("a 'something broke' ping", () => {
  it("arrives encrypted for the device, signed with Studio's VAPID key, and a tap opens its card", async () => {
    const dev = await makeDevice();
    await subscribe(dev);
    const r = await ping({ id: "broke:post-queue:2026-11-23", kind: "broke", title: "The post queue failed", body: "treg answered 500 three times.", url: "/#calendar" });
    expect(r).toMatchObject({ status: "sent", delivered: 1, duplicate: false });
    expect(sent).toHaveLength(1);

    // What iOS would see: id, title and the URL to open, nothing else.
    const msg = await decrypt(dev, sent[0].body);
    expect(msg).toEqual({ id: r.notification, title: "The post queue failed", body: null, url: `/?ping=${r.notification}` });
    expect(JSON.stringify(msg)).not.toContain("treg answered");

    // What Apple checks: the VAPID JWT, for its own origin, signed by our key.
    expect(sent[0].headers.get("Content-Encoding")).toBe("aes128gcm");
    const auth = sent[0].headers.get("Authorization")!;
    const [, jwt, k] = auth.match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(k).toBe(vapid.VAPID_PUBLIC_KEY);
    const [h, c, s] = jwt.split(".");
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(c)));
    expect(claims.aud).toBe("https://web.push.apple.com");
    expect(claims.sub).toMatch(/^(https:|mailto:)/);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, vapidVerify, b64urlDecode(s), enc.encode(`${h}.${c}`))).toBe(true);

    // The tap: the creator's app opens the notification and sees the ping with its link and details.
    const opened = (await (await call("GET", `/api/push/notifications/${r.notification}`, OWNER)).json()) as any;
    expect(opened.pings).toEqual([expect.objectContaining({ id: "broke:post-queue:2026-11-23", url: "/#calendar", body: "treg answered 500 three times." })]);
    expect((await call("GET", `/api/push/notifications/${r.notification}`, MAC)).status).toBe(403);
  });

  it("only a service token may ask for a ping, and the same id is stored once", async () => {
    await subscribe(await makeDevice());
    expect((await call("POST", "/api/push/send", OWNER, { id: "x", kind: "broke", title: "t" })).status).toBe(403);
    expect((await call("POST", "/api/push/send", null, { id: "x", kind: "broke", title: "t" })).status).toBe(403);
    const a = await ping({ id: "broke:1", kind: "broke", title: "Broke" });
    const b = await ping({ id: "broke:1", kind: "broke", title: "Broke" });
    expect(a.status).toBe("sent");
    expect(b).toMatchObject({ duplicate: true, status: "sent" });
    expect(sent).toHaveLength(1);
    expect((await call("POST", "/api/push/send", MAC, { id: "x", kind: "broke", title: "t", url: "https://evil.example" })).status).toBe(400);
  });

  it("drops a device the push service says is gone, and reports when nothing took it", async () => {
    const dev = await makeDevice();
    await subscribe(dev);
    reply = () => 410;
    const r = await ping({ id: "broke:2", kind: "broke", title: "Broke" });
    expect(r).toMatchObject({ status: "no_device", delivered: 0 });
    const list = (await (await call("GET", "/api/push/subscriptions", OWNER)).json()) as any;
    expect(list.devices).toHaveLength(0);
  });
});

describe("grouping: at most one notification per 30 minutes", () => {
  it("holds pings inside the window and sends them together once it ends", async () => {
    const dev = await makeDevice();
    await subscribe(dev);
    expect((await ping({ id: "a", kind: "decision", title: "Pick a hook for Part 5" })).status).toBe("sent");
    clock += 5 * 60_000;
    const b = await ping({ id: "b", kind: "cut_ready", title: "Part 5 cut is ready" });
    expect(b).toMatchObject({ status: "pending", held: "grouping", next_at: new Date(PT("2026-11-23T10:30:00")).toISOString() });
    clock += 10 * 60_000;
    expect((await ping({ id: "c", kind: "spend_ask", title: "HeyGen needs 6 more credits" })).held).toBe("grouping");
    expect(sent).toHaveLength(1);

    clock = PT("2026-11-23T10:29:00");
    await call("POST", "/api/push/flush", MAC);
    expect(sent).toHaveLength(1);

    clock = PT("2026-11-23T10:31:00");
    const f = (await (await call("POST", "/api/push/flush", MAC)).json()) as any;
    expect(f.sent).toHaveLength(1);
    expect(sent).toHaveLength(2);
    const msg = await decrypt(dev, sent[1].body);
    expect(msg.title).toBe("2 things need you");
    expect(msg.body).toBe("Part 5 cut is ready · HeyGen needs 6 more credits");
    const opened = (await (await call("GET", `/api/push/notifications/${msg.id}`, OWNER)).json()) as any;
    expect(opened.pings.map((p: any) => p.id)).toEqual(["b", "c"]);
    // The Notifications screen keeps every ping, grouped by its notification, newest first; owner only.
    const recent = (await (await call("GET", "/api/push/recent", OWNER)).json()) as any;
    expect(recent.pings.map((p: any) => p.id).sort()).toEqual(["a", "b", "c"]);
    expect(recent.pings.filter((p: any) => p.notification_id === msg.id).map((p: any) => p.id).sort()).toEqual(["b", "c"]);
    expect((await call("GET", "/api/push/recent", MAC)).status).toBe(403);

    // And the window starts again from that notification.
    clock = PT("2026-11-23T10:40:00");
    expect((await ping({ id: "d", kind: "broke", title: "x" })).next_at).toBe(new Date(PT("2026-11-23T11:01:00")).toISOString());
  });

  it("a test notification doesn't count toward the window", async () => {
    await subscribe(await makeDevice());
    expect(((await (await call("POST", "/api/push/test", OWNER, {})).json()) as any).delivered).toBe(1);
    expect((await ping({ id: "a", kind: "broke", title: "Broke" })).status).toBe("sent");
    expect((await call("POST", "/api/push/test", MAC, {})).status).toBe(403);
  });
});

describe("quiet hours 22:00-08:00 Pacific", () => {
  it("knows the creator's clock across daylight saving", () => {
    expect(inQuietHours(PT("2026-11-23T21:59:00"), "America/Los_Angeles")).toBe(false);
    expect(inQuietHours(PT("2026-11-23T22:00:00"), "America/Los_Angeles")).toBe(true);
    expect(inQuietHours(PT("2026-11-24T07:59:00"), "America/Los_Angeles")).toBe(true);
    expect(inQuietHours(PT("2026-11-24T08:00:00"), "America/Los_Angeles")).toBe(false);
    expect(inQuietHours(Date.parse("2026-07-01T05:30:00Z"), "America/Los_Angeles")).toBe(true); // 22:30 PDT
    expect(inQuietHours(Date.parse("2026-07-01T15:30:00Z"), "America/Los_Angeles")).toBe(false); // 08:30 PDT
    expect(quietEndsAt(PT("2026-11-23T23:10:00"), "America/Los_Angeles")).toBe(PT("2026-11-24T08:00:00"));
  });

  it("holds a night ping until 08:00 and sends the night's pings as one", async () => {
    const dev = await makeDevice();
    await subscribe(dev);
    clock = PT("2026-11-23T23:10:00");
    expect(await ping({ id: "n1", kind: "broke", title: "The 02:00 improver failed" })).toMatchObject({
      status: "pending", held: "quiet_hours", next_at: new Date(PT("2026-11-24T08:00:00")).toISOString(),
    });
    clock = PT("2026-11-24T03:00:00");
    await ping({ id: "n2", kind: "decision", title: "Approve the slate" });
    await call("POST", "/api/push/flush", MAC);
    expect(sent).toHaveLength(0);
    clock = PT("2026-11-24T08:05:00");
    await call("POST", "/api/push/flush", MAC);
    expect(sent).toHaveLength(1);
    expect((await decrypt(dev, sent[0].body)).title).toBe("2 things need you");
  });

  it("lets a scheduled post that failed within the hour before it was due through at once", async () => {
    const dev = await makeDevice();
    await subscribe(dev);
    clock = PT("2026-11-24T02:00:00");
    await ping({ id: "night", kind: "broke", title: "A routine failed" });
    const later = await ping({ id: "pf-far", kind: "post_failed", title: "Part 6 failed to schedule", due_at: "2026-11-24T18:00:00-08:00", url: "/#calendar" });
    expect(later).toMatchObject({ status: "pending", held: "quiet_hours", urgent: false });
    const soon = await ping({ id: "pf-soon", kind: "post_failed", title: "Part 6 X post failed", due_at: "2026-11-24T02:40:00-08:00", url: "/#calendar" });
    expect(soon).toMatchObject({ status: "sent", urgent: true, delivered: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0].headers.get("Urgency")).toBe("high");
    // Only the urgent one went: the others still wait for 08:00.
    const msg = await decrypt(dev, sent[0].body);
    expect(msg.title).toBe("Part 6 X post failed");
    expect(((await (await call("GET", "/api/push/status", MAC)).json()) as any).pending.map((p: any) => p.id)).toEqual(["night", "pf-far"]);
  });

  it("the failed-post window is the hour before the slot (and the slot itself)", () => {
    const due = "2026-11-24T06:00:00-08:00";
    expect(isUrgentFailedPost("post_failed", due, PT("2026-11-24T05:00:00"))).toBe(true);
    expect(isUrgentFailedPost("post_failed", due, PT("2026-11-24T04:59:00"))).toBe(false);
    expect(isUrgentFailedPost("post_failed", due, PT("2026-11-24T06:05:00"))).toBe(true);
    expect(isUrgentFailedPost("post_failed", due, PT("2026-11-24T07:00:00"))).toBe(false);
    expect(isUrgentFailedPost("broke", due, PT("2026-11-24T05:30:00"))).toBe(false);
  });

  it("an urgent failed post skips the grouping window too, taking waiting pings along by day", async () => {
    const dev = await makeDevice();
    await subscribe(dev);
    await ping({ id: "first", kind: "decision", title: "First" });
    clock += 5 * 60_000;
    expect((await ping({ id: "waiting", kind: "decision", title: "Waiting" })).held).toBe("grouping");
    const r = await ping({ id: "pf", kind: "post_failed", title: "Post failed", due_at: new Date(clock + 20 * 60_000).toISOString() });
    expect(r.status).toBe("sent");
    expect(sent).toHaveLength(2);
    expect((await decrypt(dev, sent[1].body)).title).toBe("2 things need you");
  });

  it("refuses a failed post with no due time", async () => {
    expect((await call("POST", "/api/push/send", MAC, { id: "pf", kind: "post_failed", title: "x" })).status).toBe(400);
  });
});
