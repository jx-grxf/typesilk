import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { adminPage, handleAdminApi, isAdminApi, isAdminPage } from "./admin";
import { currentUser, type SessionUser } from "./auth";
import { clientKey, type Env, fail } from "./http";

export type AppEnv = { Bindings: Env; Variables: { user: SessionUser } };
export type AppContext = Context<AppEnv>;

const isReading = (method: string): boolean => method === "GET" || method === "HEAD";

/** The raw pathname, never decoded: the gates below match on exactly what the browser sent. */
export const rawPath = (request: Request): string => new URL(request.url).pathname;

/** Answers for a known path with the wrong method. */
export const methodNotAllowed = (): Response => fail("method_not_allowed", 405);

/** A cross-site form could still reach the API with a Lax cookie on some flows; the Origin header can't be faked by a page. */
export const originGuard = createMiddleware<AppEnv>(async (c, next) => {
  if (!isReading(c.req.method) && c.req.header("Origin") !== new URL(c.req.url).origin) return fail("forbidden", 403);
  await next();
});

/** Every read hits D1 or a provider, so reads count too, just against a roomier budget than writes. */
export const rateLimit = createMiddleware<AppEnv>(async (c, next) => {
  const limiter = isReading(c.req.method) ? c.env.RATE_LIMIT_READ : c.env.RATE_LIMIT;
  if (!(await limiter.limit({ key: clientKey(c.req.raw) })).success) return fail("rate_limited", 429);
  await next();
});

/** Sign-in has to be configured at all. Logout needs only this, every other signed-in route also needs `signedIn`. */
export const signInEnabled = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.env.TICKET_SECRET) return fail("signin_off", 503);
  await next();
});

/** Loads the session's account into `c.var.user`. A rotating address can't buy a signed-in account more writes. */
export const signedIn = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.env.TICKET_SECRET) return fail("signin_off", 503);
  const user = await currentUser(c.req.raw, c.env);
  if (!user) return fail("signin_required", 401);
  if (!(await c.env.RATE_LIMIT.limit({ key: `user:${user.id}` })).success) return fail("rate_limited", 429);
  c.set("user", user);
  await next();
});

/** The same account check for reads, which already counted against the read budget and must not spend the writes. */
export const signedInRead = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.env.TICKET_SECRET) return fail("signin_off", 503);
  const user = await currentUser(c.req.raw, c.env);
  if (!user) return fail("signin_required", 401);
  c.set("user", user);
  await next();
});

/**
 * Everything whose decoded, lowercased path starts with /admin goes to the admin page handler,
 * which answers the site's 404 page unless every check passes. This runs before any other route,
 * so /ADMIN, //admin or /%61dmin can't slip past it to the static files.
 */
export const adminPageGate = createMiddleware<AppEnv>(async (c, next) => {
  const url = new URL(c.req.url);
  if (isAdminPage(url.pathname)) return adminPage(c.req.raw, c.env, url);
  await next();
});

/** The same for /api/admin*: without the gate it is the 404 of any unknown API path. */
export const adminApiGate = createMiddleware<AppEnv>(async (c, next) => {
  const url = new URL(c.req.url);
  if (isAdminApi(url.pathname)) return handleAdminApi(c.req.raw, c.env, url);
  await next();
});

/** Hands the request on to `handler` only below `prefix`, so a pattern can never match more than the old prefix check did. */
export function under(prefix: string, handler: (c: AppContext) => Promise<Response>) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (rawPath(c.req.raw).startsWith(prefix)) return handler(c);
    await next();
  });
}
