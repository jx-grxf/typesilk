import { currentUser } from "./auth";
import { clientKey, type Env, fail } from "./http";
import { visibleProfile } from "./public";
import { deviceCookie, raceDevice } from "./timeouts";

type Page = {
  pattern: RegExp;
  asset: string;
  /** False when the address is well formed but names nothing, such as a private profile. */
  exists?: (request: Request, env: Env, url: URL) => Promise<boolean>;
  withHeaders?: (request: Request, response: Response) => Promise<void>;
};

// the same as public/_headers, which a page the worker builds a new response for doesn't pass through
const PAGE_HEADERS: [string, string][] = [
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
  ["Strict-Transport-Security", "max-age=31536000; includeSubDomains"],
  ["Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()"],
];

function pageResponse(page: Response, status: number): Response {
  const response = new Response(page.body, { status, headers: page.headers });
  for (const [name, value] of PAGE_HEADERS) response.headers.set(name, value);
  return response;
}

/** The site's 404 page with a real 404 status, so crawlers and link checkers see the miss. */
async function notFound(request: Request, env: Env, url: URL): Promise<Response> {
  const page = await env.ASSETS.fetch(new Request(new URL("/404", url), request));
  return pageResponse(page, 404);
}

/**
 * One HTML page behind many addresses, such as every /u/name. Wrong methods are a 405, addresses
 * the pattern doesn't cover get the site's 404 page with a 404 status, and the rest share the
 * budget of API reads. An address that names nothing still gets its own page, which says so,
 * but with a 404 status.
 */
function servePage({ pattern, asset, exists, withHeaders }: Page) {
  return async (request: Request, env: Env, url: URL): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "HEAD") return fail("method_not_allowed", 405);
    if (!pattern.test(url.pathname)) return notFound(request, env, url);
    if (!(await env.RATE_LIMIT_READ.limit({ key: clientKey(request) })).success) return fail("rate_limited", 429);
    const [page, found] = await Promise.all([
      env.ASSETS.fetch(new Request(new URL(asset, url), request)),
      exists ? exists(request, env, url) : Promise.resolve(true),
    ]);
    const response = pageResponse(page, found ? page.status : 404);
    await withHeaders?.(request, response);
    return response;
  };
}

/** Every /u/name is the same page, which then asks the API for that name. */
export const publicProfilePage = servePage({
  pattern: /^\/u\/[a-z0-9_-]{3,20}\/?$/i,
  asset: "/u",
  exists: async (request, env, url) =>
    (await visibleProfile(request, env, url.pathname.split("/")[2] ?? "", await currentUser(request, env))) !== null,
  // a profile is opt-in to be seen, not to be indexed
  withHeaders: async (_request, response) => response.headers.set("X-Robots-Tag", "noindex"),
});

/** Every /friends/CODE is the friends page, which reads the invite code from the address. */
export const friendsPage = servePage({
  pattern: /^\/friends\/([A-Za-z0-9]{8}\/?)?$/,
  asset: "/friends",
  // an invite is for the people it was sent to, not for search results
  withHeaders: async (_request, response) => response.headers.set("X-Robots-Tag", "noindex"),
});

/** Every /race/CODE is the race page, which reads the code from the address. */
export const racePage = servePage({
  pattern: /^\/race\/[A-Za-z0-9]{6}\/?$/,
  asset: "/race",
  withHeaders: async (request, response) => {
    // a room link is for the people in it, not for search results
    response.headers.set("X-Robots-Tag", "noindex");
    // the socket's own answer may not set a cookie in every browser, so the page hands out the device id first
    const device = await raceDevice(request);
    if (device.fresh) response.headers.append("Set-Cookie", deviceCookie(device));
  },
});
