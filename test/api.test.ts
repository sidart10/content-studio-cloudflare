// Seam 1, the Studio API, exercised from the outside through the Worker's fetch handler in Cloudflare's local
// runner (D1 and R2 in Miniflare). Access JWTs are signed with a test key; the Worker verifies them exactly as it
// verifies Cloudflare's.
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import type { Jwk, JwksSource } from "../src/auth";
import { canonical, hashOf } from "../src/approvals";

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

async function sign(claims: Record<string, unknown>, key = keys.privateKey, kid = "k1") {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: `https://${TEAM}`, aud: [AUD], iat: now, nbf: now, exp: now + 3600, type: "app", ...claims }));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

const OWNER = { email: ["owner", "example.test"].join("@"), sub: "owner" };
const MAC = { common_name: "mac-sync-token.access", sub: "" };

async function call(method: string, path: string, opts: { as?: Record<string, unknown> | string | null; body?: unknown; raw?: BodyInit; envOverride?: Partial<Env> } = {}) {
  const headers = new Headers();
  if (opts.as !== null && opts.as !== undefined) headers.set("Cf-Access-Jwt-Assertion", typeof opts.as === "string" ? opts.as : await sign(opts.as));
  let body: BodyInit | undefined = opts.raw;
  if (opts.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(opts.body);
  }
  const req = new Request(`https://studio.example.com${path}`, { method, headers, body });
  return handle(req, { ...env, ...opts.envOverride } as Env, jwks);
}

const piece = (id: string, title: string) => ({ op: "set", collection: "pieces", doc_id: id, body: { id, title } });

async function all() {
  const r = await call("GET", "/api/changes?since=0&limit=2000", { as: OWNER });
  const b = (await r.json()) as { docs: { collection: string; id: string; deleted: boolean; body: any }[]; freshness: any };
  const live = new Map<string, any>();
  for (const d of b.docs) d.deleted ? live.delete(`${d.collection}/${d.id}`) : live.set(`${d.collection}/${d.id}`, d.body);
  return { live, raw: b };
}

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  jwk = { ...((await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey), kid: "k1" };
});

beforeEach(async () => {
  await env.DB.batch(["docs", "writers", "decision_log", "approvals"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

describe("who can open Studio", () => {
  it("refuses a request with no Access identity", async () => {
    const r = await call("GET", "/", { as: null });
    expect(r.status).toBe(403);
    expect(await r.text()).not.toContain("<html");
  });

  it("opens the app for the creator", async () => {
    const r = await call("GET", "/", { as: OWNER });
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("/studio-db.js");
    expect(html).toContain('rel="manifest"');
    expect(html).toContain("apple-touch-icon");
  });

  it("opens the redesigned app at / and keeps the classic page (#52)", async () => {
    const app = await (await call("GET", "/", { as: OWNER })).text();
    expect(app).toContain("/app/app.js");
    expect(app).toContain("STUDIO_OWN_CHROME");
    for (const path of ["/app/app.js", "/app/tokens.css", "/app/views/inbox.js", "/app/views/calendar.js", "/app/views/performance.js"]) {
      expect((await call("GET", path, { as: OWNER })).status).toBe(200);
    }
    const classic = await call("GET", "/classic.html", { as: OWNER });
    expect(classic.status).toBe(200);
    expect(await classic.text()).toContain("/studio-db.js");
  });

  it("serves the home-screen manifest and icon to the creator", async () => {
    expect((await call("GET", "/manifest.webmanifest", { as: OWNER })).status).toBe(200);
    expect((await call("GET", "/icons/apple-touch-icon.png", { as: OWNER })).status).toBe(200);
  });

  it("refuses the app to a service token", async () => {
    for (const path of ["/", "/index.html", "/classic.html", "/app/app.js", "/studio-db.js", "/manifest.webmanifest"]) {
      expect((await call("GET", path, { as: MAC })).status).toBe(403);
    }
  });

  it("refuses someone else's Google login", async () => {
    expect((await call("GET", "/", { as: { email: ["other", "example.test"].join("@") } })).status).toBe(403);
    expect((await call("GET", "/api/changes", { as: { email: ["other", "example.test"].join("@") } })).status).toBe(403);
  });

  it("refuses forged, expired, wrong-audience and wrong-issuer tokens", async () => {
    const other = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const cases = [
      await sign(OWNER, other.privateKey),
      await sign({ ...OWNER, exp: Math.floor(Date.now() / 1000) - 10 }),
      await sign({ ...OWNER, aud: ["another-app"] }),
      await sign({ ...OWNER, iss: "https://evil.cloudflareaccess.com" }),
      await sign(OWNER, keys.privateKey, "unknown-kid"),
      "not.a.jwt",
    ];
    for (const token of cases) expect((await call("GET", "/", { as: token })).status).toBe(403);
    // A valid token with its payload swapped for the creator's fails the signature check.
    const mac = (await sign(MAC)).split(".");
    const sid = (await sign(OWNER)).split(".");
    expect((await call("GET", "/", { as: `${mac[0]}.${sid[1]}.${mac[2]}` })).status).toBe(403);
  });

  it("lets nobody in while Access isn't configured", async () => {
    const r = await call("GET", "/", { as: OWNER, envOverride: { ACCESS_AUD: "" } });
    expect(r.status).toBe(403);
  });
});

describe("versioned batches", () => {
  it("lands a service token's batch and shows it to the app", async () => {
    const r = await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 100, writes: [piece("p1", "One"), piece("p2", "Two")] } });
    expect(r.status).toBe(200);
    const { live } = await all();
    expect(live.get("pieces/p1")).toEqual({ id: "p1", title: "One" });
    expect(live.get("pieces/p2")).toEqual({ id: "p2", title: "Two" });
  });

  it("replaces the older batch with the newer one", async () => {
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 100, replace: ["pieces"], writes: [piece("p1", "One"), piece("p2", "Two")] } });
    const r = await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 200, replace: ["pieces"], writes: [piece("p1", "One, edited"), piece("p3", "Three")] } });
    expect(r.status).toBe(200);
    const { live, raw } = await all();
    expect(live.get("pieces/p1")).toEqual({ id: "p1", title: "One, edited" });
    expect(live.has("pieces/p2")).toBe(false);
    expect(live.get("pieces/p3")).toEqual({ id: "p3", title: "Three" });
    expect(raw.docs.find((d) => d.id === "p2")?.deleted).toBe(true); // the app learns about the delete
  });

  it("refuses an older batch arriving after a newer one, and changes nothing", async () => {
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 300, writes: [piece("p1", "New")] } });
    const r = await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 250, writes: [piece("p1", "Old")] } });
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).error).toBe("stale_batch");
    expect((await all()).live.get("pieces/p1")).toEqual({ id: "p1", title: "New" });
  });

  it("keeps every part of a multi-part batch and deletes only after the last part", async () => {
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 10, replace: ["pieces"], writes: [piece("old", "Old")] } });
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 20, part: 1, parts: 2, replace: ["pieces"], writes: [piece("a", "A")] } });
    expect((await all()).live.has("pieces/old")).toBe(true);
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 20, part: 2, parts: 2, replace: ["pieces"], writes: [piece("b", "B")] } });
    const { live } = await all();
    expect([...live.keys()].sort()).toEqual(["pieces/a", "pieces/b"]);
  });

  it("only replaces documents the same writer owns", async () => {
    await call("POST", "/api/batches", { as: MAC, body: { writer: "ideas-run", version: 5, writes: [{ op: "set", collection: "ideas", doc_id: "i1", body: { t: 1 } }] } });
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 50, replace: ["ideas", "pieces"], writes: [piece("p", "P")] } });
    expect((await all()).live.get("ideas/i1")).toEqual({ t: 1 });
  });

  it("applies explicit deletes", async () => {
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 1, writes: [piece("x", "X")] } });
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 2, writes: [{ op: "delete", collection: "pieces", doc_id: "x" }] } });
    expect((await all()).live.has("pieces/x")).toBe(false);
  });

  it("does not let the creator's own login send batches", async () => {
    const r = await call("POST", "/api/batches", { as: OWNER, body: { writer: "mac-sync", version: 1, writes: [piece("x", "X")] } });
    expect(r.status).toBe(403);
  });

  it("rejects malformed batches", async () => {
    const bad = [
      { writer: "Mac Sync", version: 1, writes: [] },
      { writer: "mac-sync", version: 0, writes: [] },
      { writer: "mac-sync", version: 1, writes: [{ op: "set", collection: "pieces", doc_id: "a/b", body: {} }] },
      { writer: "mac-sync", version: 1, writes: [{ op: "set", collection: "pieces", doc_id: "a", body: "text" }] },
      { writer: "mac-sync", version: 1, part: 3, parts: 2, writes: [] },
    ];
    for (const body of bad) expect((await call("POST", "/api/batches", { as: MAC, body })).status).toBe(400);
  });

  it("pages through changes without losing any", async () => {
    const writes = Array.from({ length: 30 }, (_, i) => piece(`n${String(i).padStart(2, "0")}`, `N${i}`));
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 7, writes } });
    let since = 0;
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const r = (await (await call("GET", `/api/changes?since=${since}&limit=7`, { as: OWNER })).json()) as any;
      r.docs.forEach((d: any) => seen.add(d.id));
      since = r.seq;
      if (!r.more) break;
    }
    expect(seen.size).toBe(30);
  });

  it("doesn't resend an unchanged document", async () => {
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 1, writes: [piece("same", "S")] } });
    const seq = ((await (await call("GET", "/api/changes?since=0", { as: OWNER })).json()) as any).seq;
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 2, writes: [piece("same", "S")] } });
    const after = (await (await call("GET", `/api/changes?since=${seq}`, { as: OWNER })).json()) as any;
    expect(after.docs).toEqual([]);
  });
});

describe("the creator's collections", () => {
  it("lets the creator save a decision from the app, and the Mac read it", async () => {
    const r = await call("PUT", "/api/docs/decisions/idea-1", { as: OWNER, body: { body: { decision: "make", at: "2026-11-20" } } });
    expect(r.status).toBe(200);
    const listed = (await (await call("GET", "/api/docs/decisions", { as: MAC })).json()) as any;
    expect(listed.docs.map((d: any) => [d.id, d.body.decision])).toEqual([["idea-1", "make"]]);
  });

  it("never lets a service token write an approval or any of the creator's collections", async () => {
    for (const c of ["approvals", "decisions", "posted", "postqueue", "requests", "lanes"]) {
      const viaBatch = await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 1, writes: [{ op: "set", collection: c, doc_id: "x", body: { by: "machine" } }] } });
      expect(viaBatch.status).toBe(403);
      const viaPut = await call("PUT", `/api/docs/${c}/x`, { as: MAC, body: { body: { by: "machine" } } });
      expect(viaPut.status).toBe(403);
      const replace = await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 1, replace: [c], writes: [] } });
      expect(replace.status).toBe(403);
    }
    expect((await all()).live.size).toBe(0);
  });

  it("keeps the creator out of the agent's collections", async () => {
    expect((await call("PUT", "/api/docs/pieces/p1", { as: OWNER, body: { body: { title: "x" } } })).status).toBe(403);
  });
});

describe("machines acknowledging the creator's taps", () => {
  async function tap(c: string, id: string, body: Record<string, unknown>) {
    const r = (await (await call("PUT", `/api/docs/${c}/${id}`, { as: OWNER, body: { body } })).json()) as any;
    return r.version as number;
  }

  it("deletes an applied tap, pinned to the version read", async () => {
    const v = await tap("posted", "p1", { piece: "p1", kind: "posted" });
    expect((await call("POST", "/api/docs/posted/p1/ack", { as: MAC, body: { version: v, delete: true } })).status).toBe(200);
    expect((await all()).live.has("posted/p1")).toBe(false);
  });

  it("keeps a tap the creator changed after the machine read it", async () => {
    const v = await tap("decisions", "i1", { idea: "i1", verdict: "later" });
    await tap("decisions", "i1", { idea: "i1", verdict: "make" });
    const r = await call("POST", "/api/docs/decisions/i1/ack", { as: MAC, body: { version: v, delete: true } });
    expect(r.status).toBe(409);
    expect((await all()).live.get("decisions/i1").verdict).toBe("make");
  });

  it("moves a refresh request to started, and the app sees it", async () => {
    const v = await tap("requests", "ideas-run", { kind: "ideas-run", status: "requested", requested_at: "2026-11-20T08:44:25Z" });
    const r = await call("POST", "/api/docs/requests/ideas-run/ack", { as: MAC, body: { version: v, status: "started", started_at: "2026-11-20T09:05:00Z" } });
    expect(r.status).toBe(200);
    expect((await all()).live.get("requests/ideas-run")).toEqual({ kind: "ideas-run", status: "started", requested_at: "2026-11-20T08:44:25Z", started_at: "2026-11-20T09:05:00Z" });
  });

  it("never touches approvals, other fields, or the agent's own collections, and only for service tokens", async () => {
    expect((await call("POST", "/api/docs/approvals/a1/ack", { as: MAC, body: { version: 1, delete: true } })).status).toBe(403);
    const p = await tap("posted", "p2", { piece: "p2" });
    expect((await call("POST", "/api/docs/posted/p2/ack", { as: MAC, body: { version: p, status: "started" } })).status).toBe(400);
    expect((await call("POST", "/api/docs/posted/p2/ack", { as: OWNER, body: { version: p, delete: true } })).status).toBe(403);
    const q = await tap("requests", "r", { status: "requested" });
    expect((await call("POST", "/api/docs/requests/r/ack", { as: MAC, body: { version: q, status: "approved" } })).status).toBe(400);
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 1, writes: [piece("x", "X")] } });
    expect((await call("POST", "/api/docs/pieces/x/ack", { as: MAC, body: { version: 1, delete: true } })).status).toBe(403);
  });
});

describe("freshness", () => {
  it("names a writer that has gone quiet past its limit", async () => {
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 1, max_silence_s: 3600, writes: [] } });
    await call("POST", "/api/batches", { as: MAC, body: { writer: "ideas-run", version: 1, max_silence_s: 3600, writes: [] } });
    let f = (await (await call("GET", "/api/freshness", { as: OWNER })).json()) as any;
    expect(f.silent).toEqual([]);
    await env.DB.prepare("UPDATE writers SET last_seen = ? WHERE writer = 'mac-sync'").bind(new Date(Date.now() - 2 * 3600_000).toISOString()).run();
    f = (await (await call("GET", "/api/freshness", { as: OWNER })).json()) as any;
    expect(f.silent).toEqual(["mac-sync"]);
    expect(f.writers.find((w: any) => w.writer === "ideas-run").silent).toBe(false);
    // The app gets it with every pull.
    expect((await all()).raw.freshness.silent).toEqual(["mac-sync"]);
  });

  it("goes back to normal when the writer sends again", async () => {
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 1, max_silence_s: 3600, writes: [] } });
    await env.DB.prepare("UPDATE writers SET last_seen = ?").bind(new Date(Date.now() - 2 * 3600_000).toISOString()).run();
    await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version: 2, max_silence_s: 3600, writes: [] } });
    expect(((await (await call("GET", "/api/freshness", { as: OWNER })).json()) as any).silent).toEqual([]);
  });
});

describe("media", () => {
  const bytes = new TextEncoder().encode("not really a jpeg");
  async function name() {
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...d].map((b) => b.toString(16).padStart(2, "0")).join("") + ".jpg";
  }

  it("takes an upload named by its hash and shows it only to the creator", async () => {
    const n = await name();
    expect((await call("HEAD", `/api/media/${n}`, { as: MAC })).status).toBe(404);
    expect((await call("PUT", `/api/media/${n}`, { as: MAC, raw: bytes })).status).toBe(200);
    expect((await call("HEAD", `/api/media/${n}`, { as: MAC })).status).toBe(200);
    const got = await call("GET", `/media/${n}`, { as: OWNER });
    expect(got.status).toBe(200);
    expect(got.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new TextDecoder().decode(await got.arrayBuffer())).toBe("not really a jpeg");
    expect((await call("GET", `/media/${n}`, { as: MAC })).status).toBe(403);
    expect((await call("GET", `/media/${n}`, { as: null })).status).toBe(403);
  });

  it("refuses an upload whose name isn't its hash, and uploads from the creator's login", async () => {
    const wrong = "0".repeat(64) + ".jpg";
    expect((await call("PUT", `/api/media/${wrong}`, { as: MAC, raw: bytes })).status).toBe(400);
    expect((await call("PUT", `/api/media/${await name()}`, { as: OWNER, raw: bytes })).status).toBe(403);
  });
});

describe("decision log", () => {
  it("stores each entry once", async () => {
    const entries = [{ id: "e1", at: "2026-11-20T10:00:00Z", kind: "ask" }, { id: "e2", at: "2026-11-20T10:01:00Z", kind: "answer" }];
    const first = (await (await call("POST", "/api/decision-log", { as: MAC, body: { writer: "session-hook", entries } })).json()) as any;
    const again = (await (await call("POST", "/api/decision-log", { as: MAC, body: { writer: "session-hook", entries } })).json()) as any;
    expect(first.stored).toBe(2);
    expect(again.stored).toBe(0);
    expect((await call("POST", "/api/decision-log", { as: OWNER, body: { writer: "x", entries } })).status).toBe(403);
  });
});

describe("the approval ledger (#40)", () => {
  const TIKTOK = { project: "VID-2026-11-x", platform: "tiktok", master: "exports/master/x.mp4", caption_file: "publish/muse/tiktok.txt" };
  const X = { project: "VID-2026-11-x", platform: "x", caption_file: "publish/social/x.txt" };
  const postable = (id: string, spec: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    op: "set", collection: "pieces", doc_id: id, body: { id, title: `Post ${id}`, platform: spec.platform, status: "ready", post_spec: spec, ...extra },
  });
  async function seed(writes: unknown[], version = 1) {
    const r = await call("POST", "/api/batches", { as: MAC, body: { writer: "mac-sync", version, writes } });
    expect(r.status).toBe(200);
  }
  const rows = async () => ((await (await call("GET", "/api/approvals?since=0", { as: MAC })).json()) as any).rows as any[];
  const tapId = () => crypto.randomUUID().replace(/-/g, "");

  it("hashes a post the same way the agent's Python does", async () => {
    const v = { spec: { platform: "x", caption_file: "publish/x.txt", project: "VID-1" }, date: "2026-11-24", time: "18:00", note: "café ✓" };
    expect(canonical(v)).toBe('{"date":"2026-11-24","note":"café ✓","spec":{"caption_file":"publish/x.txt","platform":"x","project":"VID-1"},"time":"18:00"}');
    expect(await hashOf(v)).toBe("937e8013ee07d6bd280ec5132172b9fe2930dea46608d9cf92201aca124e69c9");
  });

  it("turns the creator's Post now tap into exactly one entry, scoped to that post, plus the queued post it covers", async () => {
    await seed([postable("p:x", X)]);
    const tap = tapId();
    const r = await call("POST", "/api/approvals", { as: OWNER, body: { tap, action: "post", piece: "p:x", when: "now" } });
    expect(r.status).toBe(200);
    const { entry, postqueue } = (await r.json()) as any;
    expect(entry).toMatchObject({ id: `apr-studio-${tap}`, who: "sid_tapped", button: "Post now", words: "Post now", scope_type: "item", scope_id: "p:x", decision_types: ["publish"], expires_when: "item_done", source: "studio-app" });
    expect(entry.spec_hash).toBe(await hashOf(X));
    expect(Date.parse(entry.expires) - Date.parse(entry.post_at)).toBe(48 * 3600 * 1000);
    expect(postqueue).toMatchObject({ piece: "p:x", spec: X, approval: entry.id });
    expect((await all()).live.get("postqueue/p:x")).toMatchObject({ approval: entry.id, spec: X });
    // The same press again (a retry, a double tap) is still one entry.
    const again = (await (await call("POST", "/api/approvals", { as: OWNER, body: { tap, action: "post", piece: "p:x", when: "now" } })).json()) as any;
    expect(again).toMatchObject({ repeated: true, id: entry.id });
    const ledger = await rows();
    expect(ledger.map((x) => [x.op, x.entry_id])).toEqual([["add", entry.id]]);
    expect(ledger[0].body).toEqual(entry);
    expect(JSON.stringify(ledger)).not.toContain(["owner", "example.test"].join("@"));
  });

  it("records Schedule with its time and expiry, and TikTok's AI label in the covered spec", async () => {
    await seed([postable("p:tt", TIKTOK)]);
    const at = new Date(Date.now() + 3 * 86400_000).toISOString();
    expect((await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "post", piece: "p:tt", when: "later", at } })).status).toBe(400);
    const r = (await (await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "post", piece: "p:tt", when: "later", at, ai_generated: "yes" } })).json()) as any;
    expect(r.entry).toMatchObject({ button: "Schedule", post_at: at, expires: new Date(Date.parse(at) + 48 * 3600 * 1000).toISOString() });
    expect(r.entry.spec_hash).toBe(await hashOf({ ...TIKTOK, ai_generated: "yes" }));
    expect((await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "post", piece: "p:tt", when: "later", at: "2020-01-01T00:00:00Z", ai_generated: "yes" } })).status).toBe(400);
    expect((await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "post", piece: "gone", when: "now" } })).status).toBe(404);
    expect((await rows()).length).toBe(1);
  });

  it("never lets a service token create an approval, though it can read them", async () => {
    await seed([postable("p:x", X)]);
    for (const body of [
      { tap: tapId(), action: "post", piece: "p:x", when: "now" },
      { tap: tapId(), action: "slate", week: "2026-11-23" },
      { tap: tapId(), action: "revoke", id: "standing-how-ai-learns-series" },
      { tap: tapId(), action: "confirm", id: "standing-how-ai-learns-series" },
    ]) {
      const r = await call("POST", "/api/approvals", { as: MAC, body });
      expect(r.status).toBe(403);
    }
    expect((await call("POST", "/api/approvals", { as: null, body: { tap: tapId(), action: "post", piece: "p:x", when: "now" } })).status).toBe(403);
    expect((await call("POST", "/api/approvals", { as: { email: ["other", "example.test"].join("@") }, body: { tap: tapId(), action: "post", piece: "p:x", when: "now" } })).status).toBe(403);
    expect(await rows()).toEqual([]);
    expect((await all()).live.has("postqueue/p:x")).toBe(false);
    // Nor through the document routes: approvals and queued posts are written only by the creator's tap.
    for (const c of ["approvals", "postqueue"]) {
      expect((await call("PUT", `/api/docs/${c}/x`, { as: MAC, body: { body: { by: "machine" } } })).status).toBe(403);
      expect((await call("PUT", `/api/docs/${c}/x`, { as: OWNER, body: { body: { by: "page" } } })).status).toBe(403);
    }
  });

  it("approves a week's dated posts as one slate entry listing each post's hash", async () => {
    await seed([
      postable("mon", X, { date: "2026-11-23", time: "18:00" }),
      postable("sun", TIKTOK, { date: "2026-11-29", time: "09:30" }),
      postable("nextweek", X, { date: "2026-11-30", time: "18:00" }),
      postable("undated", X, { date: null, time: null }),
      postable("notime", X, { date: "2026-11-24", time: null }),
      postable("done", X, { date: "2026-11-25", time: "10:00", status: "posted" }),
      { op: "set", collection: "pieces", doc_id: "nospec", body: { id: "nospec", date: "2026-11-24", time: "10:00" } },
    ]);
    const r = await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "slate", week: "2026-11-23" } });
    expect(r.status).toBe(200);
    const { entry } = (await r.json()) as any;
    expect(entry).toMatchObject({ who: "sid_tapped", scope_type: "slate", scope_id: "week-2026-11-23", decision_types: ["publish"], expires: "2026-12-01T08:00:00Z" });
    expect(entry.items.map((i: any) => i.piece)).toEqual(["mon", "sun"]);
    expect(entry.items[0].spec_hash).toBe(await hashOf({ spec: X, date: "2026-11-23", time: "18:00" }));
    expect((await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "slate", week: "2026-11-24" } })).status).toBe(400); // not a Monday
    expect((await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "slate", week: "2026-12-14" } })).status).toBe(400); // nothing dated
    expect((await rows()).length).toBe(1);
  });

  it("a new tap on the same week replaces its earlier approval, so a week has one live slate", async () => {
    await seed([postable("mon", X, { date: "2026-11-23", time: "18:00" }), postable("nextweek", X, { date: "2026-11-30", time: "18:00" })]);
    const tap = async (week: string) => ((await (await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "slate", week } })).json()) as any).entry;
    const a = await tap("2026-11-23");
    const other = await tap("2026-11-30");
    const b = await tap("2026-11-23");
    const c = await tap("2026-11-23");
    expect(a.replaces).toBeUndefined();
    expect(b.replaces).toEqual([a.id]);
    expect(c.replaces).toEqual([b.id]);
    const got = await rows();
    const revoked = got.filter((x) => x.op === "revoke").map((x) => x.entry_id);
    expect(revoked).toEqual([a.id, b.id]); // the other week's approval is untouched
    expect(revoked).not.toContain(other.id);
    const live = got.filter((x) => x.op === "add" && !revoked.includes(x.entry_id)).map((x) => x.entry_id);
    expect(live.sort()).toEqual([c.id, other.id].sort());
  });

  it("records Still OK and Withdraw on a standing approval", async () => {
    await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "confirm", id: "apr-20261120-6187777c" } });
    await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "revoke", id: "apr-20261120-6187777c" } });
    const got = await rows();
    expect(got.map((x) => [x.op, x.entry_id, x.body])).toEqual([
      ["confirm", "apr-20261120-6187777c", {}],
      ["revoke", "apr-20261120-6187777c", { reason: "withdrawn in Studio" }],
    ]);
    const page = (await (await call("GET", `/api/approvals?since=${got[0].seq}`, { as: MAC })).json()) as any;
    expect(page.rows.map((x: any) => x.op)).toEqual(["revoke"]);
  });

  it("lets the post queue mark a tap it couldn't take as send it, for a confirm in Claude", async () => {
    await seed([postable("p:x", X)]);
    await call("POST", "/api/approvals", { as: OWNER, body: { tap: tapId(), action: "post", piece: "p:x", when: "now" } });
    const doc = ((await (await call("GET", "/api/docs/postqueue/p:x", { as: MAC })).json()) as any);
    const r = await call("POST", "/api/docs/postqueue/p:x/ack", { as: MAC, body: { version: doc.version, status: "needs_confirm", error: "The cloud run refused it.", confirm: "yes, post p:x" } });
    expect(r.status).toBe(200);
    expect((await all()).live.get("postqueue/p:x")).toMatchObject({ status: "needs_confirm", confirm: "yes, post p:x", approval: doc.body.approval });
    expect((await call("POST", "/api/docs/postqueue/p:x/ack", { as: MAC, body: { version: doc.version + 1, status: "done" } })).status).toBe(400);
  });
});
