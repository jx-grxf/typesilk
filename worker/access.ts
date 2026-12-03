// Cloudflare Access signs a JWT for every request it lets through. Checking it here means a
// request that went around Access, or an Access app set up for the wrong path, still gets nothing.

type Jwk = JsonWebKey & { kid?: string };
type Claims = { aud?: unknown; iss?: unknown; exp?: unknown; nbf?: unknown; iat?: unknown };

const KEYS_TTL_MS = 10 * 60_000;
// an unknown key id refetches the keys, but a stream of forged ids must not turn into a stream of fetches
const REFETCH_GAP_MS = 60_000;
const CLOCK_SKEW_S = 30;
const MAX_TOKEN = 8192;
const TEAM_DOMAIN = /^[a-z0-9-]{1,63}\.cloudflareaccess\.com$/;

let cached: { team: string; keys: Map<string, CryptoKey>; at: number } | null = null;
let lastFetch = 0;

function base64urlBytes(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("not base64url");
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

function decodeJson(text: string): Record<string, unknown> | null {
  const value = JSON.parse(new TextDecoder().decode(base64urlBytes(text))) as unknown;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Accepts "team.cloudflareaccess.com" with or without https:// and a trailing slash; anything else is no team at all. */
export function teamDomain(value: string | undefined): string | null {
  const host = (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, "")
    .replace(/\/$/, "");
  return TEAM_DOMAIN.test(host) ? host : null;
}

async function fetchKeys(team: string): Promise<Map<string, CryptoKey>> {
  lastFetch = Date.now();
  const response = await fetch(`https://${team}/cdn-cgi/access/certs`, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`access certs ${response.status}`);
  const body = (await response.json()) as { keys?: Jwk[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (jwk.kty !== "RSA" || typeof jwk.kid !== "string" || (jwk.alg !== undefined && jwk.alg !== "RS256")) continue;
    const { kid, kty, n, e } = jwk;
    keys.set(
      kid,
      await crypto.subtle.importKey(
        "jwk",
        { kty, n, e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      ),
    );
  }
  cached = { team, keys, at: lastFetch };
  return keys;
}

async function keyFor(team: string, kid: string): Promise<CryptoKey | null> {
  const now = Date.now();
  const fresh = cached && cached.team === team && now - cached.at < KEYS_TTL_MS ? cached.keys : null;
  const known = fresh?.get(kid);
  if (known) return known;
  // also while the endpoint fails: a stale cache must not turn every request into a fetch
  if (now - lastFetch < REFETCH_GAP_MS) return null;
  return (await fetchKeys(team)).get(kid) ?? null;
}

/** True only for an RS256 token signed by the team's current keys, for this application, inside its lifetime. */
export async function verifyAccessJwt(
  token: string | null,
  teamValue: string | undefined,
  audience: string | undefined,
  now = Date.now(),
): Promise<boolean> {
  const team = teamDomain(teamValue);
  if (!token || !team || !audience || token.length > MAX_TOKEN) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [head, body, signature] = parts as [string, string, string];
  try {
    const header = decodeJson(head);
    const claims = decodeJson(body) as Claims | null;
    if (!header || !claims || header.alg !== "RS256" || typeof header.kid !== "string") return false;

    const seconds = now / 1000;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(audience)) return false;
    if (claims.iss !== `https://${team}`) return false;
    if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S <= seconds) return false;
    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf - CLOCK_SKEW_S > seconds))
      return false;
    if (claims.iat !== undefined && (typeof claims.iat !== "number" || claims.iat - CLOCK_SKEW_S > seconds))
      return false;

    const key = await keyFor(team, header.kid);
    if (!key) return false;
    return await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64urlBytes(signature),
      new TextEncoder().encode(`${head}.${body}`),
    );
  } catch (error) {
    // a malformed token or an unreachable key endpoint both end in no
    console.warn("access jwt", error instanceof Error ? error.message : "invalid");
    return false;
  }
}

/** Tests start each case from an empty key cache. */
export function forgetAccessKeys(): void {
  cached = null;
  lastFetch = 0;
}
