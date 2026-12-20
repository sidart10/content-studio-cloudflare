// Who is calling. Cloudflare Access sits in front of the whole hostname and adds a signed JWT
// (Cf-Access-Jwt-Assertion) to every request it lets through. The Worker checks that JWT itself and refuses
// anything without a valid one, so a misconfigured Access app still fails closed.
//
// owner:   the JWT carries the creator's email (Google login through Access).
// service: the JWT carries a service token's common_name and no email (machine writers: the Mac's sync,
//          the ideas run, cloud routines). Service identities can write data through the API but never open the app.

export type Identity = { role: "owner"; email: string } | { role: "service"; clientId: string };

export interface Jwk extends JsonWebKey {
  kid?: string;
}
export type JwksSource = (teamDomain: string) => Promise<{ keys: Jwk[] }>;

const CERTS_TTL_MS = 10 * 60 * 1000;
let certsCache: { team: string; at: number; keys: Jwk[] } | null = null;

export const fetchAccessCerts: JwksSource = async (teamDomain) => {
  if (certsCache && certsCache.team === teamDomain && Date.now() - certsCache.at < CERTS_TTL_MS) {
    return { keys: certsCache.keys };
  }
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`access certs: HTTP ${res.status}`);
  const body = (await res.json()) as { keys: Jwk[] };
  certsCache = { team: teamDomain, at: Date.now(), keys: body.keys };
  return body;
};

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeJson(part: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(b64urlDecode(part)));
}

export async function identify(
  request: Request,
  env: Pick<Env, "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD" | "OWNER_EMAIL">,
  jwks: JwksSource = fetchAccessCerts,
): Promise<Identity | null> {
  const team = (env.ACCESS_TEAM_DOMAIN || "").trim();
  const aud = (env.ACCESS_AUD || "").trim();
  const owner = (env.OWNER_EMAIL || "").trim().toLowerCase();
  if (!team || !aud || !owner) return null; // not configured: nobody gets in
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header: Record<string, unknown>, payload: Record<string, unknown>;
  try {
    header = decodeJson(parts[0]);
    payload = decodeJson(parts[1]);
  } catch {
    return null;
  }
  if (header.alg !== "RS256") return null;
  let keys: Jwk[];
  try {
    keys = (await jwks(team)).keys;
  } catch {
    return null;
  }
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlDecode(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) return null;

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp < now) return null;
  if (typeof payload.nbf === "number" && payload.nbf > now + 60) return null;
  if (payload.iss !== `https://${team}`) return null;
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) return null;

  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (email) return email === owner ? { role: "owner", email } : null;
  const cn = typeof payload.common_name === "string" ? payload.common_name : "";
  if (cn) return { role: "service", clientId: cn };
  return null;
}
