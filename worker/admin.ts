import { verifyAccessJwt } from "./access";
import {
  type AdminAction,
  dailyFlagAction,
  kickAction,
  readOverview,
  removeBestAction,
  timeoutAction,
} from "./admin-data";
import { currentUser, type SessionUser } from "./auth";
import { clientKey, type Env, fail, readJson, sameId } from "./http";
import { readTraffic } from "./traffic";

// The admin page answers exactly like a missing page unless every check passes: the owner's
// typesilk session, a Cloudflare Access token for this application, and all of the config.

const PAGE_PATH = "/admin";
const API_PREFIX = "/api/admin/";

const ACTIONS: Record<string, AdminAction> = {
  timeout: timeoutAction,
  kick: kickAction,
  "daily-flag": dailyFlagAction,
  "remove-best": removeBestAction,
};

const PAGE_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self' data:",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
};

// the script and styles are public build output with nothing secret in them; this shell is what the gate guards
const PAGE = `<!doctype html>
<html lang="en" data-theme="noir">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Admin | typesilk</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="stylesheet" href="/assets/admin.css" />
    <script type="module" src="/assets/admin.js"></script>
  </head>
  <body>
    <header class="page-head">
      <a class="logo" href="/">typesilk</a>
      <nav aria-label="admin" id="admin-nav"></nav>
    </header>
    <main class="page-body admin" id="admin">
      <h1>Admin</h1>
      <p class="board-status" id="admin-status" role="status">Loading.</p>
    </main>
  </body>
</html>
`;

/** Decoded, lowercased and with doubled slashes folded, so /ADMIN, //admin and /%61dmin all count as admin paths. */
export function normalizedPath(pathname: string): string {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // a broken escape stays as it was and is matched as written
  }
  return path.toLowerCase().replace(/\/{2,}/g, "/");
}

export const isAdminPage = (pathname: string): boolean => normalizedPath(pathname).startsWith(PAGE_PATH);
export const isAdminApi = (pathname: string): boolean => normalizedPath(pathname).startsWith(API_PREFIX.slice(0, -1));

/** The signed-in admin, or null for anyone and anything else. Every missing piece of config is a no. */
export async function adminGate(request: Request, env: Env): Promise<SessionUser | null> {
  const adminId = env.ADMIN_USER_ID?.trim();
  if (!adminId || !env.ACCESS_TEAM_DOMAIN?.trim() || !env.ACCESS_AUD?.trim()) return null;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!(await verifyAccessJwt(token, env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD.trim()))) return null;
  const user = await currentUser(request, env);
  if (!user || !(await sameId(user.id, adminId))) return null;
  return user;
}

function failClosed(error: unknown): null {
  console.error("admin gate", error);
  return null;
}

/** The site's ordinary 404 page with a 404 status, the same answer as for any path that doesn't exist. */
async function notFoundPage(env: Env, url: URL): Promise<Response> {
  const page = await env.ASSETS.fetch(new Request(new URL("/404", url)));
  return new Response(page.body, { status: 404, headers: page.headers });
}

/** Everything under /admin. Only GET /admin itself is a page, and only behind the gate. */
export async function adminPage(request: Request, env: Env, url: URL): Promise<Response> {
  // over the budget it is the same 404, so a 429 can't tell anyone that the worker answers here
  if (!(await env.RATE_LIMIT_READ.limit({ key: clientKey(request) })).success) return notFoundPage(env, url);
  const admin = await adminGate(request, env).catch(failClosed);
  const isPage = url.pathname === PAGE_PATH && (request.method === "GET" || request.method === "HEAD");
  if (!admin || !isPage) return notFoundPage(env, url);
  return new Response(request.method === "HEAD" ? null : PAGE, { headers: PAGE_HEADERS });
}

/** Everything under /api/admin/. Without the gate it is the same 404 as any unknown API path. */
export async function handleAdminApi(request: Request, env: Env, url: URL): Promise<Response> {
  const admin = await adminGate(request, env).catch(failClosed);
  if (!admin) return fail("not_found", 404);
  const name = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) : "";

  if (name === "overview" || name === "traffic") {
    if (request.method !== "GET") return fail("method_not_allowed", 405);
    return name === "overview" ? readOverview(env) : readTraffic(env);
  }
  const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : undefined;
  if (!action) return fail("not_found", 404);
  if (request.method !== "POST") return fail("method_not_allowed", 405);
  // checked here as well as for the whole API, so this stays safe if the API's own check ever moves
  if (request.headers.get("Origin") !== url.origin) return fail("forbidden", 403);
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json"))
    return fail("unsupported_media_type", 415);
  if (!(await env.RATE_LIMIT.limit({ key: `admin:${admin.id}` })).success) return fail("rate_limited", 429);
  const body = await readJson(request, 4096);
  if (!body) return fail("bad_request", 400);
  return action(request, env, admin, body);
}
