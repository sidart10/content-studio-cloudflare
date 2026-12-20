// Share links (src/share.ts): Studio makes a short-lived, unguessable public link to one master for Instagram to fetch;
// content-studio-share serves it (with byte ranges) until it expires or is deleted. Fixture bytes only.
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { purgeShares, serveShare } from "../src/share";
import type { Jwk, JwksSource } from "../src/auth";

const TEAM = "studio-test.cloudflareaccess.com";
const AUD = "test-aud";
let keys: CryptoKeyPair;
let jwk: Jwk;
const jwks: JwksSource = async () => ({ keys: [jwk] });
const b64url = (data: Uint8Array | string) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let s = "";
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
async function sign(claims: Record<string, unknown>) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: `https://${TEAM}`, aud: [AUD], iat: now, nbf: now, exp: now + 3600, type: "app", ...claims }));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}
const OWNER = { email: ["owner", "example.test"].join("@"), sub: "owner" };
const MAC = { common_name: "mac-token.access", sub: "" };

async function call(method: string, path: string, as: Record<string, unknown> | null, body?: unknown) {
  const headers = new Headers();
  if (as) headers.set("Cf-Access-Jwt-Assertion", await sign(as));
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return handle(new Request(`https://studio.example.com${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env as Env, jwks);
}
const pub = (path: string, init: RequestInit = {}, now?: number) =>
  serveShare(new Request(`https://content-studio-share.example.workers.dev${path}`, init), env as Env, now);

const MASTER = "projects/VID-2026-12-fixture/exports/master/short--publish-master--9x16--r001.mp4";
const DATA = new TextEncoder().encode("0123456789abcdefghij");

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  jwk = { ...((await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey), kid: "k1" };
});
beforeEach(async () => {
  const res = await env.MEDIA.list();
  if (res.objects.length) await env.MEDIA.delete(res.objects.map((o) => o.key));
  await env.MEDIA.put(MASTER, DATA, { httpMetadata: { contentType: "video/mp4" } });
});

async function share(body: unknown = { key: MASTER }) {
  const r = await call("POST", "/api/store/shares", MAC, body);
  return { status: r.status, body: (await r.json()) as Record<string, string> };
}
const pathOf = (url: string) => new URL(url).pathname;

describe("making a link", () => {
  it("gives the service token an unguessable link on the share host that serves the master", async () => {
    const s = await share();
    expect(s.status).toBe(200);
    expect(s.body.token).toMatch(/^[a-f0-9]{64}$/);
    expect(s.body.url).toBe(`https://studio-share.example.com/v/${s.body.token}.mp4`);
    expect(s.body.url).not.toContain("VID-2026-12-fixture");
    const r = await pub(pathOf(s.body.url));
    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Type")).toBe("video/mp4");
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(DATA);
  });

  it("serves byte ranges and HEAD", async () => {
    const s = await share();
    const r = await pub(pathOf(s.body.url), { headers: { Range: "bytes=2-5" } });
    expect(r.status).toBe(206);
    expect(r.headers.get("Content-Range")).toBe("bytes 2-5/20");
    expect(await r.text()).toBe("2345");
    const h = await pub(pathOf(s.body.url), { method: "HEAD" });
    expect(h.status).toBe(200);
    expect(h.headers.get("Content-Length")).toBe("20");
  });

  it("refuses the creator's browser, no identity, keys outside masters and jobs, and missing objects", async () => {
    expect((await call("POST", "/api/store/shares", OWNER, { key: MASTER })).status).toBe(403);
    expect((await call("POST", "/api/store/shares", null, { key: MASTER })).status).toBe(403);
    expect((await share({ key: "projects/VID-2026-12-fixture/edit/raw/sid-face.mp4" })).status).toBe(400);
    expect((await share({ key: "libraries/presenter/sid.mp4" })).status).toBe(400);
    expect((await share({ key: "projects/VID-2026-12-fixture/exports/master/../edit/x.mp4" })).status).toBe(400);
    expect((await share({ key: "projects/VID-2026-12-fixture/exports/master/missing.mp4" })).status).toBe(404);
    expect((await share({ key: MASTER, minutes: 100000 })).status).toBe(400);
  });

  it("is never listed or served by the store API", async () => {
    const s = await share();
    const r = await call("GET", `/api/store/object/shares/${s.body.token}.json`, MAC);
    expect(r.status).toBe(400);
  });
});

describe("ending a link", () => {
  it("404s after DELETE", async () => {
    const s = await share();
    expect((await call("DELETE", `/api/store/shares/${s.body.token}`, MAC)).status).toBe(200);
    expect((await pub(pathOf(s.body.url))).status).toBe(404);
  });

  it("404s after it expires, and the cron removes the record", async () => {
    const s = await share({ key: MASTER, minutes: 5 });
    expect((await pub(pathOf(s.body.url), {}, Date.now() + 6 * 60_000)).status).toBe(404);
    expect(await purgeShares(env as Env, Date.now() + 6 * 60_000)).toBe(1);
    expect((await env.MEDIA.list({ prefix: "shares/" })).objects.length).toBe(0);
  });

  it("404s for made-up tokens, the wrong extension and other paths; only GET and HEAD", async () => {
    const s = await share();
    expect((await pub(`/v/${"0".repeat(64)}.mp4`)).status).toBe(404);
    expect((await pub(`/v/${s.body.token}.png`)).status).toBe(404);
    expect((await pub(`/${MASTER}`)).status).toBe(404);
    expect((await pub(pathOf(s.body.url), { method: "PUT", body: "x" })).status).toBe(405);
  });
});
