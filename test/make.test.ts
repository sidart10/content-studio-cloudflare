// The Make tab (#43) through the Worker's fetch handler in Cloudflare's local runner: the make/cuts documents as the
// Mac sends them, the creator's beat notes and voice notes, the private cut media with byte ranges, and the cut-ready ping.
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../src/index";
import { parseRange } from "../src/make";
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
const MAC = { common_name: "mac-sync-token.access", sub: "" };

async function call(method: string, path: string, opts: { as?: Record<string, unknown> | null; body?: unknown; raw?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers = new Headers(opts.headers);
  if (opts.as) headers.set("Cf-Access-Jwt-Assertion", await sign(opts.as));
  let body: BodyInit | undefined = opts.raw;
  if (opts.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(opts.body);
  }
  return handle(new Request(`https://studio.example.com${path}`, { method, headers, body }), env as Env, jwks);
}
const hex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  jwk = { ...((await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey), kid: "k1" };
});
beforeEach(async () => {
  await env.DB.batch(["docs", "writers", "decision_log"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

const MANIFEST_PHASES: Record<string, string> = { "VID-a": "asset_production", "VID-b": "rough_cut_review", "VID-c": "packaging" };

describe("the Make list", () => {
  it("shows each project's stage exactly as its manifest's phase (test oracle)", async () => {
    const writes = Object.entries(MANIFEST_PHASES).map(([id, phase]) => ({ op: "set", collection: "make", doc_id: id, body: { id, phase, title: id } }));
    expect((await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 10, replace: ["make"], writes } })).status).toBe(200);
    const r = await call("GET", "/api/docs/make", { as: OWNER });
    const { docs } = (await r.json()) as { docs: { id: string; body: { phase: string } }[] };
    expect(Object.fromEntries(docs.map((d) => [d.id, d.body.phase]))).toEqual(MANIFEST_PHASES);
  });

  it("drops a project that left production at the next sync, so nothing stale stays", async () => {
    const w = (id: string) => ({ op: "set", collection: "make", doc_id: id, body: { id, phase: "editing" } });
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 10, replace: ["make"], writes: [w("VID-a"), w("VID-b")] } });
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 11, replace: ["make"], writes: [w("VID-b")] } });
    const { docs } = (await (await call("GET", "/api/docs/make", { as: OWNER })).json()) as { docs: { id: string }[] };
    expect(docs.map((d) => d.id)).toEqual(["VID-b"]);
  });

  it("serves the Make view in the app", async () => {
    // The redesigned app (#52) hosts the module in its Make tab; the classic page keeps its own tab.
    const html = await (await call("GET", "/", { as: OWNER })).text();
    expect(html).toContain("/studio-make.js");
    expect(html).toContain("/app/views/make.js");
    expect((await call("GET", "/app/views/make.js", { as: OWNER })).status).toBe(200);
    const classic = await (await call("GET", "/classic.html", { as: OWNER })).text();
    expect(classic).toContain('id="tab-make"');
    expect(classic).toContain('<section class="view" id="make"');
    expect(classic).toContain("/studio-make.js");
    expect((await call("GET", "/studio-make.js", { as: OWNER })).status).toBe(200);
    expect((await call("GET", "/studio-make.js", { as: MAC })).status).toBe(403);
  });
});

describe("beat notes", () => {
  const note = { cut: "VID-a--v03", project: "VID-a", version: "v03", sent_at: "2026-11-22T10:00:00Z", items: [
    { beat: "B2", kind: "note", said: "slower here" }, { beat: "B5", kind: "note", said: "wrong photo" }, { beat: "B1", kind: "ok" }] };

  it("lets the creator send notes and the Mac clear them once filed", async () => {
    const put = await call("PUT", "/api/docs/cutnotes/VID-a--v03--1", { as: OWNER, body: { body: note } });
    expect(put.status).toBe(200);
    const got = (await (await call("GET", "/api/docs/cutnotes/VID-a--v03--1", { as: MAC })).json()) as { version: number; body: typeof note };
    expect(got.body.items.filter((i) => i.kind === "note").map((i) => i.beat)).toEqual(["B2", "B5"]);
    const ack = await call("POST", "/api/docs/cutnotes/VID-a--v03--1/ack", { as: MAC, body: { version: got.version, delete: true } });
    expect(ack.status).toBe(200);
    expect((await call("GET", "/api/docs/cutnotes/VID-a--v03--1", { as: OWNER })).status).toBe(404);
  });

  it("never lets a machine write the creator's notes", async () => {
    const r = await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 1, writes: [{ op: "set", collection: "cutnotes", doc_id: "x", body: note }] } });
    expect(r.status).toBe(403);
    expect((await call("PUT", "/api/docs/cutnotes/x", { as: MAC, body: { body: note } })).status).toBe(403);
  });

  it("keeps a voice note private: the creator uploads and plays it, the Mac reads it, nobody else", async () => {
    const audio = new TextEncoder().encode("fake m4a bytes of a held note");
    const name = `${await hex(audio)}.m4a`;
    expect((await call("PUT", `/api/make/voice/${name}`, { as: MAC, raw: audio })).status).toBe(403);
    expect((await call("PUT", `/api/make/voice/${"0".repeat(64)}.m4a`, { as: OWNER, raw: audio })).status).toBe(400);
    const up = await call("PUT", `/api/make/voice/${name}`, { as: OWNER, raw: audio });
    expect(up.status).toBe(200);
    expect(((await up.json()) as { url: string }).url).toBe(`/make-media/voice/${name}`);
    expect(new TextDecoder().decode(await (await call("GET", `/api/make/voice/${name}`, { as: MAC })).arrayBuffer())).toBe("fake m4a bytes of a held note");
    expect((await call("GET", `/make-media/voice/${name}`, { as: OWNER })).status).toBe(200);
    expect((await call("GET", `/make-media/voice/${name}`, { as: MAC })).status).toBe(403);
    expect((await call("GET", `/make-media/voice/${name}`, { as: null })).status).toBe(403);
  });
});

describe("cut media", () => {
  const bytes = new Uint8Array(1000).map((_, i) => i % 251);

  it("stores a cut copy from the Mac and plays it to the creator in byte ranges", async () => {
    const name = `${await hex(bytes)}.mp4`;
    expect((await call("PUT", `/api/make/media/${name}`, { as: OWNER, raw: bytes })).status).toBe(403);
    expect((await call("HEAD", `/api/make/media/${name}`, { as: MAC })).status).toBe(404);
    const up = await call("PUT", `/api/make/media/${name}`, { as: MAC, raw: bytes });
    expect(up.status).toBe(200);
    expect((await call("HEAD", `/api/make/media/${name}`, { as: MAC })).status).toBe(200);

    const whole = await call("GET", `/make-media/${name}`, { as: OWNER });
    expect(whole.status).toBe(200);
    expect(whole.headers.get("Content-Type")).toBe("video/mp4");
    expect(whole.headers.get("Accept-Ranges")).toBe("bytes");
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(bytes);

    const part = await call("GET", `/make-media/${name}`, { as: OWNER, headers: { Range: "bytes=0-1" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe("bytes 0-1/1000");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.slice(0, 2));
    const tail = await call("GET", `/make-media/${name}`, { as: OWNER, headers: { Range: "bytes=990-" } });
    expect(tail.status).toBe(206);
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(bytes.slice(990));
    expect((await call("GET", `/make-media/${name}`, { as: OWNER, headers: { Range: "bytes=5000-" } })).status).toBe(416);
  });

  it("never plays a cut to a service token or without a sign-in", async () => {
    const name = `${await hex(bytes)}.mp4`;
    await call("PUT", `/api/make/media/${name}`, { as: MAC, raw: bytes });
    expect((await call("GET", `/make-media/${name}`, { as: MAC })).status).toBe(403);
    expect((await call("GET", `/make-media/${name}`, { as: null })).status).toBe(403);
    expect((await call("GET", `/media/${name}`, { as: OWNER })).status).toBe(404);
  });

  it("refuses a name that isn't the file's hash", async () => {
    expect((await call("PUT", `/api/make/media/${"a".repeat(64)}.mp4`, { as: MAC, raw: bytes })).status).toBe(400);
    expect((await call("PUT", `/api/make/media/../x.mp4`, { as: MAC, raw: bytes })).status).toBe(404);
  });

  it("parses the ranges iPhone Safari sends", () => {
    expect(parseRange("bytes=0-1", 10)).toEqual({ start: 0, end: 1 });
    expect(parseRange("bytes=5-", 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange("bytes=0-99", 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=10-", 10)).toBe("invalid");
    expect(parseRange(null, 10)).toBeNull();
  });
});

describe("the cut-ready ping hook sends one push", () => {
  it("fires once for a new cut_ready ping, not again when the Mac re-sends it", async () => {
    const log = vi.spyOn(console, "log");
    const ping = { op: "set", collection: "pings", doc_id: "cut-ready--VID-a--v04", body: { kind: "cut_ready", cut: "VID-a--v04", project: "VID-a", version: "v04", rerendered: ["B2", "B5"], at: "2026-11-22T12:00:00Z" } };
    const pings = () => log.mock.calls.map((c) => String(c[0])).filter((s) => s.includes('"cut_ready_ping"'));
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 20, writes: [ping] } });
    expect(pings()).toHaveLength(1);
    expect(JSON.parse(pings()[0])).toMatchObject({ cut: "VID-a--v04", beats: ["B2", "B5"] });
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 21, writes: [ping] } });
    expect(pings()).toHaveLength(1);
    log.mockRestore();
    // #50: the ping is queued as one push for the creator's phone, with a tap that opens the project in Make
    const { results } = await env.DB.prepare(`SELECT id, kind, title, url FROM push_pings WHERE kind = 'cut_ready'`).all();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: "cut_ready:VID-a--v04", kind: "cut_ready", url: "/#/make?project=VID-a" });
  });
});
