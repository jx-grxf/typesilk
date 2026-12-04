import { INVITE_MS } from "../src/live-protocol";
import type { SessionUser } from "./auth";
import { areFriends } from "./friends";
import { type Env, fail, json } from "./http";
import { openRoom } from "./race";
import { parseBody, presenceBody, usernameBody } from "./schemas";
import { deviceTimedOut, raceDevice } from "./timeouts";
import { freshSince, hubOf, tellHubs } from "./user-hub";

export { UserHub } from "./user-hub";

// The HTTP side of presence and race invites. The account's tabs talk to its UserHub over
// /api/live; inviting and the presence setting are plain requests, so the checks stay here.

/** GET /api/live with a WebSocket upgrade: this tab joins the account's hub. */
export async function connectLive(request: Request, env: Env, url: URL, user: SessionUser): Promise<Response> {
  if (request.headers.get("Upgrade") !== "websocket") return fail("upgrade_required", 426);
  // a page elsewhere could open a socket with this visitor's cookies; only our own pages may
  if (request.headers.get("Origin") !== url.origin) return fail("forbidden", 403);
  if (!user.username) return fail("username_required", 409);
  return hubOf(env, user.id).fetch(
    new Request("https://hub/connect", {
      headers: {
        Upgrade: "websocket",
        "X-Hub-User": user.id,
        "X-Hub-Username": user.username,
        "X-Hub-Show": user.show_presence === 1 ? "1" : "0",
      },
    }),
  );
}

/**
 * POST /api/live/invite with { username }: opens a room and asks the friend into it. Only a friend
 * who shows their status and has typesilk open can be asked; anyone else answers "not_online".
 */
export async function inviteFriend(request: Request, env: Env, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(request, usernameBody);
  if (!parsed.ok) return parsed.response;
  if (!user.username) return fail("username_required", 409);
  const db = env.DB;
  const target = await db
    .prepare(
      `SELECT users.id, users.username, users.show_presence, presence.updated_at AS seen
       FROM users LEFT JOIN presence ON presence.user_id = users.id
       WHERE users.username = ? AND users.banned_at IS NULL`,
    )
    .bind(parsed.data.username.trim().toLowerCase())
    .first<{ id: string; username: string; show_presence: number; seen: number | null }>();
  if (!target || target.id === user.id || !(await areFriends(db, user.id, target.id))) return fail("not_found", 404);
  if (target.show_presence !== 1 || target.seen === null || target.seen <= freshSince()) return fail("not_online", 409);
  if (await deviceTimedOut(db, (await raceDevice(request)).hash)) return fail("timed_out", 403);
  const code = await openRoom(env);
  if (!code) return fail("server_error", 500);
  const id = crypto.randomUUID();
  const expiresAt = Date.now() + INVITE_MS;
  const sent = await hubOf(env, target.id).fetch("https://hub/invite", {
    method: "POST",
    body: JSON.stringify({ id, from: user.username, fromName: user.display_name, fromId: user.id, code, expiresAt }),
  });
  if (!sent.ok) return fail("not_online", 409);
  await hubOf(env, user.id).fetch("https://hub/sent", {
    method: "POST",
    body: JSON.stringify({ id, to: target.username, toId: target.id, code, expiresAt }),
  });
  return json({ code, expiresIn: INVITE_MS });
}

/** POST /api/me/presence with { show }: whether friends see when this account is online. */
export async function setPresence(request: Request, env: Env, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(request, presenceBody);
  if (!parsed.ok) return parsed.response;
  const show = parsed.data.show;
  await env.DB.prepare("UPDATE users SET show_presence = ? WHERE id = ?")
    .bind(show ? 1 : 0, user.id)
    .run();
  await tellHubs(env, [user.id], "/settings", { show });
  return json({ show });
}
