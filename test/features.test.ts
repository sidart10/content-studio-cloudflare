import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

async function sign(claims: Record<string, unknown>, key = keys.privateKey, kid = "k1") {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: `https://${TEAM}`, aud: [AUD], iat: now, nbf: now, exp: now + 3600, type: "app", ...claims }));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

const OWNER = { email: ["owner", "example.test"].join("@"), sub: "owner" };
const SERVICE = { common_name: "sync-token.access", sub: "" };

async function call(path: string, opts: { as?: Record<string, unknown> | null; envOverride?: Record<string, unknown> } = {}) {
  const headers = new Headers();
  if (opts.as !== null && opts.as !== undefined) headers.set("Cf-Access-Jwt-Assertion", await sign(opts.as));
  const req = new Request(`https://studio.example.com${path}`, { method: "GET", headers });
  const merged = { ...env, ...opts.envOverride } as Env;
  return handle(req, merged, jwks);
}

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  jwk = { ...((await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey), kid: "k1" };
});

describe("ENABLE_AGENTS_BOARD worker feature flag", () => {
  it("refuses unauthenticated requests to /api/config", async () => {
    const r = await call("/api/config", { as: null });
    expect(r.status).toBe(403);
  });

  it("reports features.agentsBoard === false when unset or '0'", async () => {
    for (const val of [undefined, "", "0", "false"]) {
      const r = await call("/api/config", { as: OWNER, envOverride: { ENABLE_AGENTS_BOARD: val } });
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ features: { agentsBoard: false } });

      const me = await call("/api/me", { as: OWNER, envOverride: { ENABLE_AGENTS_BOARD: val } });
      expect(me.status).toBe(200);
      expect(await me.json()).toEqual({ role: "owner", email: OWNER.email, features: { agentsBoard: false } });
    }
  });

  it("reports features.agentsBoard === true when ENABLE_AGENTS_BOARD === '1'", async () => {
    const r = await call("/api/config", { as: OWNER, envOverride: { ENABLE_AGENTS_BOARD: "1" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ features: { agentsBoard: true } });

    const svc = await call("/api/config", { as: SERVICE, envOverride: { ENABLE_AGENTS_BOARD: "1" } });
    expect(svc.status).toBe(200);
    expect(await svc.json()).toEqual({ features: { agentsBoard: true } });

    const me = await call("/api/me", { as: OWNER, envOverride: { ENABLE_AGENTS_BOARD: "1" } });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ role: "owner", email: OWNER.email, features: { agentsBoard: true } });
  });
});

function installDomStubs() {
  const noop = () => {};
  const sheets: string[] = [];
  const elStub = () => {
    const node: any = {
      innerHTML: "",
      textContent: "",
      className: "",
      dataset: {},
      style: { setProperty: noop, removeProperty: noop },
      classList: { add: noop, remove: noop, toggle: noop },
      addEventListener: noop,
      querySelector: () => elStub(),
      querySelectorAll: () => [],
      setAttribute: noop,
      getAttribute: () => null,
      append: noop,
      remove: noop,
      focus: noop,
      offsetHeight: 0,
      hidden: false,
    };
    return node;
  };
  const body = elStub();
  body.append = (...nodes: any[]) => {
    for (const n of nodes) if (n?.innerHTML) sheets.push(n.innerHTML);
  };
  const docStub = {
    title: "",
    head: elStub(),
    body,
    documentElement: { style: { overflow: "" } },
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => elStub(),
    addEventListener: noop,
  };
  const winStub: Record<string, unknown> = {
    addEventListener: noop,
    scrollTo: noop,
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: noop,
    location: { hash: "#/", assign: noop, replace: noop },
    history: { back: noop, replaceState: noop },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  };
  vi.stubGlobal("window", winStub);
  vi.stubGlobal("document", docStub);
  vi.stubGlobal("location", winStub.location);
  vi.stubGlobal("history", winStub.history);
  vi.stubGlobal("localStorage", winStub.localStorage);
  vi.stubGlobal("addEventListener", noop);
  vi.stubGlobal("scrollTo", noop);
  vi.stubGlobal("scrollY", 0);
  vi.stubGlobal("requestAnimationFrame", winStub.requestAnimationFrame);
  vi.stubGlobal("cancelAnimationFrame", noop);
  return { win: winStub, sheets };
}

describe("ENABLE_AGENTS_BOARD UI gating", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("hides Agents tab, Start making, team inbox cards, board tags, and propNote when agentsBoard is false, and enables all when true", async () => {
    const { win, sheets } = installDomStubs();
    // @ts-expect-error Untyped browser ES module
    const app = (await import("../src/app/app.js")) as any;
    // @ts-expect-error Untyped browser ES module
    const team = (await import("../src/app/views/team.js")) as any;
    // @ts-expect-error Untyped browser ES module
    const ideas = (await import("../src/app/views/ideas.js")) as any;
    // @ts-expect-error Untyped browser ES module
    const inbox = (await import("../src/app/views/inbox.js")) as any;
    // @ts-expect-error Untyped browser ES module
    const agent = (await import("../src/app/views/agent.js")) as any;
    // @ts-expect-error Untyped browser ES module
    await import("../src/app/views/make.js");

    app.S.loaded = true;
    app.S.col = {
      meta: {
        board: {
          tasks: [{ id: "t-blocked", state: "blocked", holder: "claude", text: "Need decision\nDetails", labels: { idea: "idea-1" } }],
          for_sid: [{ id: "t-mine", text: "Approve external setup", labels: {} }],
          done: [],
        },
      },
      requests: {
        "make-idea-1": { kind: "make", idea: "idea-1", status: "failed", error: "offline", title: "Demo idea" },
        "board-task-1": { kind: "board-task", status: "failed", error: "offline", title: "Task" },
      },
      ideas: {},
      slate: {},
      lanes: {},
      pieces: {},
      make: {},
      cuts: {},
      cutnotes: {},
      approvals: {},
      inbox: {},
    };

    // Flag OFF (default / self-hosted)
    app.setFeatures({ agentsBoard: false });
    expect((win.STUDIO_FEATURES as { agentsBoard: boolean }).agentsBoard).toBe(false);
    expect(app.getTabOrder()).toEqual(["make", "inbox", "calendar", "performance"]);
    expect(app.getTabOrder()).not.toContain("team");
    expect(app.resolveRoute("#/team").id).toBe("make");
    expect(app.resolveRoute("#team").id).toBe("make");
    expect(team.teamCount()).toBe(0);
    expect(team.taskForIdea("idea-1")).toBeNull();
    expect(ideas.startHtml({ id: "idea-1", title: "Demo idea" })).toBe("");
    const offCardIds = inbox.allCards().map((c: any) => c.id);
    expect(offCardIds.some((id: string) => id.startsWith("team:"))).toBe(false);
    expect(offCardIds).not.toContain("req:make-idea-1");
    expect(offCardIds).not.toContain("req:board-task-1");
    expect((win.S as any).makeAsks).toEqual({});
    expect((win.S as any).boardTasks).toEqual([]);
    agent.openProposal({ id: "prop-1", title: "Raise budget" });
    expect(sheets.at(-1)).not.toContain('id="propNote"');
    expect(sheets.at(-1)).not.toContain("Send to an agent");

    // Flag ON (owner live deploy)
    app.setFeatures({ agentsBoard: true });
    expect((win.STUDIO_FEATURES as { agentsBoard: boolean }).agentsBoard).toBe(true);
    expect(app.getTabOrder()).toEqual(["make", "inbox", "team", "calendar", "performance"]);
    expect(app.resolveRoute("#/team").id).toBe("team");
    expect(team.teamCount()).toBe(2);
    expect(team.taskForIdea("idea-1")?.id).toBe("t-blocked");
    const htmlOn = ideas.startHtml({ id: "idea-2", title: "Second idea" });
    expect(htmlOn).toContain("Start making");
    expect(htmlOn).toContain('id="makeNote"');
    const onCardIds = inbox.allCards().map((c: any) => c.id);
    expect(onCardIds).toContain("team:t-blocked");
    expect(onCardIds).toContain("team:mine");
    expect(onCardIds).toContain("req:make-idea-1");
    expect(onCardIds).toContain("req:board-task-1");
    expect((win.S as any).boardTasks).toHaveLength(1);
    expect(Object.keys((win.S as any).makeAsks)).toContain("make-idea-1");
    agent.openProposal({ id: "prop-1", title: "Raise budget" });
    expect(sheets.at(-1)).toContain('id="propNote"');
    expect(sheets.at(-1)).toContain("Send to an agent");
  });

  it("studio-make.js fails closed when STUDIO_FEATURES is undefined or false and lazily fetches /api/config once", async () => {
    const { win } = installDomStubs();
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const project = { id: "VID-1", title: "Demo", waits_on: ["Decide next move"] };

    // 1. Before /api/config resolves (and when fetch fails): STUDIO_FEATURES undefined/false -> hidden
    // @ts-expect-error Untyped browser ES module
    await import("../public/studio-make.js");
    const make = win.StudioMake as any;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/config", expect.objectContaining({ credentials: "same-origin" }));
    expect(make._gateHtml(project, "research", null)).toBe("");
    await make._ensureFeatures();
    expect((win.STUDIO_FEATURES as { agentsBoard: boolean }).agentsBoard).toBe(false);
    expect(make._gateHtml(project, "research", null)).toBe("");

    // 2. Fresh classic page load when /api/config returns agentsBoard: true -> mkReply rendered
    vi.resetModules();
    vi.unstubAllGlobals();
    const classic = installDomStubs();
    let resolveConfig!: (v: unknown) => void;
    const fetchTrue = vi.fn().mockImplementation(
      () => new Promise((resolve) => { resolveConfig = resolve; }),
    );
    vi.stubGlobal("fetch", fetchTrue);
    // @ts-expect-error Untyped browser ES module
    await import("../public/studio-make.js");
    const makeOn = classic.win.StudioMake as any;
    expect(makeOn._gateHtml(project, "research", null)).toBe(""); // still closed until /api/config resolves
    resolveConfig({ ok: true, json: async () => ({ features: { agentsBoard: true } }) });
    await makeOn._ensureFeatures();
    expect((classic.win.STUDIO_FEATURES as { agentsBoard: boolean }).agentsBoard).toBe(true);
    const replyHtml = makeOn._gateHtml(project, "research", null);
    expect(replyHtml).toContain('id="mkReply"');
    expect(replyHtml).toContain("Reply to an agent");
    expect(fetchTrue).toHaveBeenCalledTimes(1);
  });
});
