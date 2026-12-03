import { clientKey, type Env, fail } from "./http";
import { deviceCookie, raceDevice } from "./timeouts";

type Page = { pattern: RegExp; asset: string; withHeaders?: (request: Request, response: Response) => Promise<void> };

/**
 * One HTML page behind many addresses, such as every /u/name. Wrong methods are a 405, addresses
 * the pattern doesn't cover get the site's 404 page, and the rest share the budget of API reads.
 */
function servePage({ pattern, asset, withHeaders }: Page) {
  return async (request: Request, env: Env, url: URL): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "HEAD") return fail("method_not_allowed", 405);
    if (!pattern.test(url.pathname)) return env.ASSETS.fetch(new Request(new URL("/404", url), request));
    if (!(await env.RATE_LIMIT_READ.limit({ key: clientKey(request) })).success) return fail("rate_limited", 429);
    const page = await env.ASSETS.fetch(new Request(new URL(asset, url), request));
    const response = new Response(page.body, page);
    await withHeaders?.(request, response);
    return response;
  };
}

/** Every /u/name is the same page, which then asks the API for that name. */
export const publicProfilePage = servePage({
  pattern: /^\/u\/[a-z0-9_-]{3,20}\/?$/i,
  asset: "/u",
  // a profile is opt-in to be seen, not to be indexed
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
