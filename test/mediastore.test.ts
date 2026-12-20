// The media store (content-agent#42) through the Worker's fetch handler in Cloudflare's local runner: what the Mac
// pushes, what a cloud run may write (inbox only), hash checks, moves to trash and quarantine, multipart uploads,
// byte ranges, and that nothing opens without an Access identity. Fixture bytes only; no real media.
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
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
const CLOUD = { common_name: "cloud-token.access", sub: "" };

type Opts = { as?: Record<string, unknown> | null; body?: unknown; raw?: Uint8Array; headers?: Record<string, string>; env?: Partial<Env> };
async function call(method: string, path: string, opts: Opts = {}) {
  const headers = new Headers(opts.headers);
  if (opts.as) headers.set("Cf-Access-Jwt-Assertion", await sign(opts.as));
  let body: BodyInit | undefined = opts.raw;
  if (opts.raw) headers.set("Content-Length", String(opts.raw.byteLength));
  if (opts.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(opts.body);
  }
  const e = { ...(env as Env), ...(opts.env || {}) } as Env;
  return handle(new Request(`https://studio.example.com${path}`, { method, headers, body }), e, jwks);
}
const hex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
const bytes = (s: string) => new TextEncoder().encode(s);
const obj = (k: string) => `/api/store/object/${k.split("/").map(encodeURIComponent).join("/")}`;
async function put(key: string, data: Uint8Array, as: Record<string, unknown> = MAC, extra: Record<string, string> = {}, e?: Partial<Env>) {
  return call("PUT", obj(key), { as, raw: data, headers: { "X-Content-SHA256": await hex(data), ...extra }, env: e });
}
async function listAll(prefix: string, as: Record<string, unknown> = MAC) {
  return ((await (await call("GET", `/api/store/list?prefix=${encodeURIComponent(prefix)}`, { as })).json()) as { objects: Record<string, unknown>[] }).objects;
}

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  jwk = { ...((await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey), kid: "k1" };
});
beforeEach(async () => {
  let cursor: string | undefined;
  do {
    const res = await env.MEDIA.list({ cursor });
    if (res.objects.length) await env.MEDIA.delete(res.objects.map((o) => o.key));
    cursor = res.truncated ? res.cursor : undefined;
  } while (cursor);
});

const MASTER = "projects/VID-2026-11-fixture/exports/master/fixture short.mp4";

describe("reading and writing", () => {
  it("opens for nobody without an Access identity", async () => {
    expect((await call("GET", "/api/store/list?prefix=projects/")).status).toBe(403);
    expect((await call("PUT", obj(MASTER), { raw: bytes("x"), headers: { "X-Content-SHA256": await hex(bytes("x")) } })).status).toBe(403);
  });

  it("stores what the Mac pushes with its sha256 and serves it back byte for byte", async () => {
    const data = bytes("fixture master bytes");
    const r = await put(MASTER, data, MAC, { "X-Store-Writer": "mac:fixture" });
    expect(r.status).toBe(200);
    const [row] = await listAll("projects/VID-2026-11-fixture/");
    expect(row).toMatchObject({ key: MASTER, size: data.byteLength, sha256: await hex(data), verified: "r2" });
    expect(String(row.writer)).toContain("mac-token.access");
    const head = await call("HEAD", obj(MASTER), { as: CLOUD });
    expect(head.status).toBe(200);
    expect(head.headers.get("X-Content-SHA256")).toBe(await hex(data));
    const got = new Uint8Array(await (await call("GET", obj(MASTER), { as: CLOUD })).arrayBuffer());
    expect(await hex(got)).toBe(await hex(data));
  });

  it("serves byte ranges", async () => {
    await put(MASTER, bytes("0123456789"));
    const r = await call("GET", obj(MASTER), { as: MAC, headers: { Range: "bytes=2-5" } });
    expect(r.status).toBe(206);
    expect(r.headers.get("Content-Range")).toBe("bytes 2-5/10");
    expect(await r.text()).toBe("2345");
    expect((await call("GET", obj(MASTER), { as: MAC, headers: { Range: "bytes=50-" } })).status).toBe(416);
  });

  it("refuses bytes that don't match their sha256 and stores nothing", async () => {
    const r = await call("PUT", obj(MASTER), { as: MAC, raw: bytes("changed on the way"), headers: { "X-Content-SHA256": await hex(bytes("what the Mac hashed")) } });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toBe("hash_mismatch");
    expect((await call("HEAD", obj(MASTER), { as: MAC })).status).toBe(404);
  });

  it("needs a sha256 on every write", async () => {
    const r = await call("PUT", obj(MASTER), { as: MAC, raw: bytes("x") });
    expect(r.status).toBe(400);
  });

  it("lets the creator read but never write", async () => {
    await put(MASTER, bytes("m"));
    expect((await call("GET", "/api/store/list?prefix=projects/", { as: OWNER })).status).toBe(200);
    expect((await put(MASTER, bytes("sid"), OWNER)).status).toBe(403);
  });

  it("says when nothing changed and refuses a write over an object it didn't expect", async () => {
    await put(MASTER, bytes("v1"));
    const again = (await (await put(MASTER, bytes("v1"))).json()) as { unchanged?: boolean };
    expect(again.unchanged).toBe(true);
    const r = await put(MASTER, bytes("v2"), MAC, { "X-If-Match-SHA256": await hex(bytes("v0")) });
    expect(r.status).toBe(412);
    expect((await put(MASTER, bytes("v2"), MAC, { "X-If-Match-SHA256": await hex(bytes("v1")) })).status).toBe(200);
  });
});

describe("who writes where", () => {
  const MACS = { MEDIA_MAC_CLIENT_IDS: "mac-token.access" } as unknown as Partial<Env>;

  it("keeps projects, libraries and job results to the Mac's token once the creator names it", async () => {
    expect((await put(MASTER, bytes("c"), CLOUD, {}, MACS)).status).toBe(403);
    expect((await put("libraries/sound-bank/tracks/a.mp3", bytes("c"), CLOUD, {}, MACS)).status).toBe(403);
    expect((await put("jobs/job_1/out.mp4", bytes("c"), CLOUD, {}, MACS)).status).toBe(403);
    expect((await put(MASTER, bytes("m"), MAC, {}, MACS)).status).toBe(200);
    expect((await call("DELETE", obj(MASTER), { as: CLOUD, env: MACS })).status).toBe(403);
  });

  it("lets a cloud run write the inbox, never over something already there", async () => {
    const key = `inbox/run-1/${MASTER}`;
    expect((await put(key, bytes("cloud made"), CLOUD, {}, MACS)).status).toBe(200);
    expect(((await (await put(key, bytes("cloud made"), CLOUD, {}, MACS)).json()) as { unchanged?: boolean }).unchanged).toBe(true);
    const again = await put(key, bytes("another take"), CLOUD, {}, MACS);
    expect(again.status).toBe(409);
  });

  it("refuses keys outside the layout or that climb out of it", async () => {
    for (const k of ["make/abc.mp4", "projects/VID-x", "projects/VID-x/../../etc", "projects//x/y", "trash/2026-11-23/projects/a/b"]) {
      const r = await call("PUT", `/api/store/object/${k}`, { as: MAC, raw: bytes("x"), headers: { "X-Content-SHA256": await hex(bytes("x")) } });
      expect([400, 403]).toContain(r.status);
    }
    const enc = await call("PUT", "/api/store/object/projects/VID-x/%2E%2E/a.mp4", { as: MAC, raw: bytes("x"), headers: { "X-Content-SHA256": await hex(bytes("x")) } });
    expect(enc.status).toBe(400);
    expect((await call("GET", "/api/store/list?prefix=make/", { as: MAC })).status).toBe(400);
  });

  it("never touches the older cover, cut and voice keys", async () => {
    await env.MEDIA.put("make/aaaa.mp4", "cut");
    expect((await call("GET", "/api/store/object/make/aaaa.mp4", { as: MAC })).status).toBe(400);
    expect((await call("GET", "/api/store/list?prefix=", { as: MAC })).status).toBe(400);
  });
});

describe("moves, never hard deletes", () => {
  it("moves a removed object to trash under today's date", async () => {
    await put(MASTER, bytes("old"));
    const r = (await (await call("DELETE", obj(MASTER), { as: MAC })).json()) as { to: string };
    const day = new Date().toISOString().slice(0, 10);
    expect(r.to).toBe(`trash/${day}/${MASTER}`);
    expect((await call("HEAD", obj(MASTER), { as: MAC })).status).toBe(404);
    const [row] = await listAll(`trash/${day}/`);
    expect(row).toMatchObject({ key: r.to, sha256: await hex(bytes("old")), from: MASTER });
    expect((await call("DELETE", obj(r.to), { as: MAC })).status).toBe(400);
  });

  it("quarantines a mismatch with its reason", async () => {
    await put(MASTER, bytes("bytes"));
    const r = await call("POST", "/api/store/quarantine", { as: MAC, body: { key: MASTER, reason: "pull: sha256 differs", found_sha256: "f".repeat(64) } });
    expect(r.status).toBe(200);
    const [row] = await listAll("quarantine/");
    expect(row).toMatchObject({ key: `quarantine/${MASTER}`, reason: "pull: sha256 differs" });
    expect((await call("HEAD", obj(MASTER), { as: MAC })).status).toBe(404);
  });
});

describe("big files", () => {
  it("uploads a master in parts and records the sha256 the Mac claimed", async () => {
    const part1 = new Uint8Array(5 * 1024 * 1024).fill(7);
    const part2 = bytes("tail");
    const whole = new Uint8Array(part1.byteLength + part2.byteLength);
    whole.set(part1);
    whole.set(part2, part1.byteLength);
    const sha = await hex(whole);
    const start = (await (await call("POST", "/api/store/uploads", { as: MAC, body: { key: MASTER, sha256: sha, size: whole.byteLength } })).json()) as { uploadId: string };
    const q = `?key=${encodeURIComponent(MASTER)}`;
    const id = encodeURIComponent(start.uploadId);
    const p1 = (await (await call("PUT", `/api/store/uploads/${id}/1${q}`, { as: MAC, raw: part1 })).json()) as { etag: string };
    const p2 = (await (await call("PUT", `/api/store/uploads/${id}/2${q}`, { as: MAC, raw: part2 })).json()) as { etag: string };
    const done = await call("POST", `/api/store/uploads/${id}/complete`, { as: MAC, body: { key: MASTER, parts: [{ partNumber: 1, etag: p1.etag }, { partNumber: 2, etag: p2.etag }] } });
    expect(done.status).toBe(200);
    const head = await call("HEAD", obj(MASTER), { as: CLOUD });
    expect(head.headers.get("X-Content-SHA256")).toBe(sha);
    expect(head.headers.get("X-Store-Verified")).toBe("client");
    expect(await hex(new Uint8Array(await (await call("GET", obj(MASTER), { as: CLOUD })).arrayBuffer()))).toBe(sha);
  });

  it("sends a single write over 95 MB to the multipart route", async () => {
    const r = await call("PUT", obj(MASTER), { as: MAC, headers: { "X-Content-SHA256": "a".repeat(64), "Content-Length": String(96 * 1024 * 1024) } });
    expect([411, 413]).toContain(r.status);
  });
});

describe("status", () => {
  it("counts objects and bytes per area", async () => {
    await put(MASTER, bytes("12345"));
    await put("libraries/sound-bank/a.mp3", bytes("123"));
    await put(`inbox/run-1/${MASTER}`, bytes("1"));
    const s = (await (await call("GET", "/api/store/status", { as: OWNER })).json()) as { areas: Record<string, { objects: number; bytes: number }> };
    expect(s.areas.projects).toMatchObject({ objects: 1, bytes: 5 });
    expect(s.areas.libraries).toMatchObject({ objects: 1, bytes: 3 });
    expect(s.areas.inbox).toMatchObject({ objects: 1, bytes: 1 });
    expect(s.areas.trash.objects).toBe(0);
  });
});
