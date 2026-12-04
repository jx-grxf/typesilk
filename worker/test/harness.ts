import { vi } from "vitest";
import { type Env, sha256 } from "../http";
import { testDatabase } from "./d1";

export const ORIGIN = "https://typesilk.com";
export const ADMIN_ID = "e67b03c3-ff85-45c2-9906-b3b31422f627";
export const OTHER_ID = "11111111-2222-4333-8444-555555555555";
export const TEAM = "typesilk.cloudflareaccess.com";
export const AUD = "4f1c0de5aud";
export const KID = "test-key";

export type Harness = Awaited<ReturnType<typeof harness>>;

/** A worker env on an in-memory database, with the admin and one other account signed in. */
export async function harness(overrides: Partial<Env> = {}) {
  const { db, sqlite } = testDatabase();
  const raceCalls: { code: string; path: string; body: string; headers: Headers }[] = [];
  const assets = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path === "/404")
      return new Response("<h1>No page at this address.</h1>", { headers: { "Content-Type": "text/html" } });
    if (path === "/race") return new Response("race page", { headers: { "Content-Type": "text/html" } });
    if (path === "/u") return new Response("profile page", { headers: { "Content-Type": "text/html" } });
    if (path === "/friends") return new Response("friends page", { headers: { "Content-Type": "text/html" } });
    return new Response("missing", { status: 404 });
  });
  const env: Env = {
    ASSETS: { fetch: assets } as unknown as Fetcher,
    DB: db,
    RACE: {
      idFromName: (name: string) => name,
      get: (code: string) => ({
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          raceCalls.push({
            code,
            path: new URL(request.url).pathname,
            body: await request.text(),
            headers: request.headers,
          });
          return new Response("ok");
        },
      }),
    } as unknown as DurableObjectNamespace,
    RATE_LIMIT: { limit: async () => ({ success: true }) },
    RATE_LIMIT_READ: { limit: async () => ({ success: true }) },
    TICKET_SECRET: "ticket-secret",
    ADMIN_USER_ID: ADMIN_ID,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    CF_ZONE_ID: "355986ea16398b2cee05c6b9b0a15b9a",
    CF_ANALYTICS_TOKEN: "analytics-token",
    ...overrides,
  };
  const now = Date.now();
  for (const [id, username, token] of [
    [ADMIN_ID, "owner", "admin-token"],
    [OTHER_ID, "someone", "other-token"],
  ] as const) {
    sqlite
      .prepare("INSERT INTO users (id, username, display_name, created_at) VALUES (?, ?, ?, ?)")
      .run(id, username, username, now);
    sqlite.prepare("INSERT INTO identities (provider, provider_id, user_id) VALUES ('github', ?, ?)").run(username, id);
    sqlite
      .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(await sha256(token), id, now + 3_600_000);
  }
  return { env, db, sqlite, assets, raceCalls };
}

export const session = (token: string): string => `__Host-typesilk_session=${token}`;

const encoder = new TextEncoder();
const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const encodeJson = (value: unknown): string => base64url(encoder.encode(JSON.stringify(value)));

export async function accessKeys() {
  const algorithm = {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  };
  const real = (await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"])) as CryptoKeyPair;
  const forged = (await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = {
    ...((await crypto.subtle.exportKey("jwk", real.publicKey)) as JsonWebKey),
    kid: KID,
    alg: "RS256",
    use: "sig",
  };
  return { real, forged, jwk };
}

type Claims = Record<string, unknown>;

export async function signJwt(
  key: CryptoKey,
  claims: Claims = {},
  header: Record<string, unknown> = {},
): Promise<string> {
  const seconds = Math.floor(Date.now() / 1000);
  const head = encodeJson({ alg: "RS256", kid: KID, typ: "JWT", ...header });
  const body = encodeJson({
    aud: [AUD],
    iss: `https://${TEAM}`,
    iat: seconds,
    nbf: seconds,
    exp: seconds + 600,
    sub: "owner",
    type: "app",
    ...claims,
  });
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(`${head}.${body}`));
  return `${head}.${body}.${base64url(new Uint8Array(signature))}`;
}

/** Answers the Access key fetch; anything else the worker fetches is a test failure unless `other` handles it. */
export function stubFetch(jwk: JsonWebKey, other?: (request: Request) => Promise<Response>) {
  const calls: Request[] = [];
  const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push(request);
    if (request.url === `https://${TEAM}/cdn-cgi/access/certs`)
      return Response.json({ keys: [jwk], public_cert: {}, public_certs: [] });
    if (other) return other(request);
    throw new Error(`unexpected fetch ${request.url}`);
  });
  vi.stubGlobal("fetch", fetchStub);
  return calls;
}

export function request(path: string, init: RequestInit & { jwt?: string; token?: string } = {}): Request {
  const headers = new Headers(init.headers);
  if (init.jwt) headers.set("Cf-Access-Jwt-Assertion", init.jwt);
  if (init.token) headers.append("Cookie", session(init.token));
  if (init.method && init.method !== "GET" && !headers.has("Origin")) headers.set("Origin", ORIGIN);
  return new Request(`${ORIGIN}${path}`, { ...init, headers });
}
