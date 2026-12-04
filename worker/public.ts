import type { Relation } from "../src/friends-data";
import { emptyProfile, type Profile } from "../src/profile";
import { mergeProfiles, sanitizeProfile } from "../src/profile-merge";
import { type PublicProfile, toPublic } from "../src/public-profile-data";
import { currentUser, type SessionUser } from "./auth";
import { type Env, fail, json } from "./http";
import { type RemovedBest, removedBests, withinLimits } from "./profile-limits";
import { parseBody, publicBody } from "./schemas";

type Owner = { id: string; username: string; display_name: string | null };

const USERNAME = /^[a-z0-9_-]{3,20}$/;
const CACHE_SECONDS = 60;
// the most a profile can have: twelve devices and the archive they fold into
const MAX_SHARES = 13;

const edgeCache = (): Cache | undefined => (typeof caches === "undefined" ? undefined : caches.default);
const cacheKey = (origin: string, username: string): Request => new Request(new URL(`/api/u/${username}`, origin));

async function loadPublic(env: Env, username: string): Promise<PublicProfile | null> {
  const owner = await env.DB.prepare(
    "SELECT id, username, display_name FROM users WHERE username = ? AND public_profile = 1 AND banned_at IS NULL",
  )
    .bind(username)
    .first<Owner>();
  if (!owner) return null;
  return toPublic(await publicStats(env.DB, owner.id), owner.username, owner.display_name);
}

/** The merged profile a public page shows, held to the speed limit and to the bests the admin removed. */
export async function publicStats(db: D1Database, userId: string): Promise<Profile> {
  const [{ results }, removed] = await Promise.all([
    db
      .prepare("SELECT data FROM profile_shares WHERE user_id = ? LIMIT ?")
      .bind(userId, MAX_SHARES)
      .all<{ data: string }>(),
    removedBests(db, userId),
  ]);
  return shownStats(
    results.map((row) => row.data),
    removed,
  );
}

export function shownStats(shares: string[], removed: RemovedBest[]): Profile {
  if (shares.length === 0) return emptyProfile();
  return mergeProfiles(shares.map((data) => withinLimits(sanitizeProfile(JSON.parse(data)), removed)));
}

/**
 * GET /api/u/:username. Private, missing and banned profiles all answer the same 404, so the
 * endpoint can't be used to find out which names exist. Public answers sit in the edge cache for a
 * minute, which keeps the merge of every device off D1 for repeat visits and scrapers alike. A
 * friend also sees a private profile, uncached, and a signed-in viewer learns how they stand.
 */
export async function readPublicProfile(request: Request, env: Env, name: string): Promise<Response> {
  const viewer = await currentUser(request, env);
  const body = await visibleProfile(request, env, name, viewer);
  if (!body) return fail("not_found", 404);
  // browsers don't keep it, so turning a profile private takes effect on the next visit
  return json(viewer ? { ...body, relation: await relationTo(env.DB, viewer, body.username) } : body);
}

/** The profile under `name` as `viewer` may see it: public ones for everyone, private ones for friends too. */
export async function visibleProfile(
  request: Request,
  env: Env,
  name: string,
  viewer: SessionUser | null,
): Promise<PublicProfile | null> {
  const shown = await cachedPublicProfile(request, env, name);
  if (shown || !viewer) return shown;
  const username = name.toLowerCase();
  if (!USERNAME.test(username)) return null;
  const owner = await env.DB.prepare(
    `SELECT users.id, users.username, users.display_name FROM users
     JOIN friends ON friends.friend_id = users.id AND friends.user_id = ?
     WHERE users.username = ? AND users.banned_at IS NULL`,
  )
    .bind(viewer.id, username)
    .first<Owner>();
  if (!owner) return null;
  return toPublic(await publicStats(env.DB, owner.id), owner.username, owner.display_name);
}

async function relationTo(db: D1Database, viewer: SessionUser, username: string): Promise<Relation> {
  if (viewer.username?.toLowerCase() === username.toLowerCase()) return "self";
  const row = await db
    .prepare(
      `SELECT
         EXISTS (SELECT 1 FROM friends WHERE user_id = ?1 AND friend_id = users.id) AS friend,
         EXISTS (SELECT 1 FROM friend_requests WHERE from_id = users.id AND to_id = ?1 AND declined_at IS NULL) AS incoming,
         EXISTS (SELECT 1 FROM friend_requests WHERE from_id = ?1 AND to_id = users.id AND withdrawn_at IS NULL) AS outgoing
       FROM users WHERE username = ?2`,
    )
    .bind(viewer.id, username)
    .first<{ friend: number; incoming: number; outgoing: number }>();
  if (row?.friend) return "friend";
  if (row?.incoming) return "incoming";
  if (row?.outgoing) return "outgoing";
  return "none";
}

/** The public profile under `name`, or null for a private, missing or banned one, through the same minute of edge cache. */
export async function cachedPublicProfile(request: Request, env: Env, name: string): Promise<PublicProfile | null> {
  const username = name.toLowerCase();
  if (!USERNAME.test(username)) return null;
  const cache = edgeCache();
  const key = cacheKey(request.url, username);
  const hit = await cache?.match(key);
  let body: PublicProfile | null;
  if (hit) {
    body = (await hit.json()) as PublicProfile | null;
  } else {
    body = await loadPublic(env, username);
    await cache?.put(
      key,
      new Response(JSON.stringify(body), { headers: { "Cache-Control": `public, max-age=${CACHE_SECONDS}` } }),
    );
  }
  return body;
}

/** Drops the cached answer, so a change of visibility or a deleted account shows at once. */
export async function forgetPublicProfile(request: Request, username: string | null): Promise<void> {
  if (username) await edgeCache()?.delete(cacheKey(request.url, username));
}

/** POST /api/me/public with { public: boolean }. Needs a username, since that is the address. */
export async function setPublicProfile(request: Request, env: Env, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(request, publicBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  if (!user.username) return fail("username_required", 409);
  // either answer counts as the one-time question about who may see the profile
  await env.DB.prepare(
    "UPDATE users SET public_profile = ?, visibility_asked_at = COALESCE(visibility_asked_at, ?) WHERE id = ?",
  )
    .bind(body.public ? 1 : 0, Date.now(), user.id)
    .run();
  await forgetPublicProfile(request, user.username);
  return json({ public: body.public });
}
