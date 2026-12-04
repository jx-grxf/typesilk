import type { RankedSetup } from "../src/ranked";
import { clearSession, currentUser, enabledProviders, renewSession, type SessionUser, sessionToken } from "./auth";
import { forgetFriendData, openRequests } from "./friends";
import { type Env, fail, json, sha256 } from "./http";
import { forgetSetup } from "./leaderboard";
import { validUsername } from "./names";
import { forgetPublicProfile } from "./public";
import { namesBody, parseBody } from "./schemas";

type PublicUser = {
  id: string;
  username: string | null;
  displayName: string | null;
  publicProfile: boolean;
  /** False until the account has said who may see its profile. */
  visibilityAsked: boolean;
  showPresence: boolean;
};

function publicUser(user: SessionUser): PublicUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    publicProfile: user.public_profile === 1,
    visibilityAsked: user.visibility_asked_at !== null,
    showPresence: user.show_presence === 1,
  };
}

/** GET /api/me, on every page: the account, how many friend requests wait, the ways to sign in, and a renewed cookie when a session is due for one. */
export async function readMe(request: Request, env: Env): Promise<Response> {
  const user = await currentUser(request, env);
  const requests = user?.username ? await openRequests(env.DB, user.id) : 0;
  const renewed = user ? await renewSession(request, env) : null;
  return json(
    { user: user ? publicUser(user) : null, requests, providers: enabledProviders(env) },
    200,
    renewed ? { "Set-Cookie": renewed } : {},
  );
}

export async function updateNames(request: Request, env: Env, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(request, namesBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  const displayName = body.displayName;
  let username = user.username;
  if (!username) {
    username = validUsername(body.username);
    if (!username) return fail("bad_username", 400);
  } else if (body.username !== undefined && validUsername(body.username) !== username) {
    return fail("username_locked", 409);
  }
  try {
    await env.DB.prepare("UPDATE users SET username = ?, display_name = ? WHERE id = ?")
      .bind(username, displayName, user.id)
      .run();
  } catch (error) {
    if (String(error).includes("UNIQUE")) return fail("username_taken", 409);
    throw error;
  }
  return json({ user: { ...publicUser(user), username, displayName } });
}

export async function deleteAccount(request: Request, env: Env, user: SessionUser): Promise<Response> {
  const { results: boards } = await env.DB.prepare("SELECT mode, length, language FROM setup_bests WHERE user_id = ?")
    .bind(user.id)
    .all<RankedSetup>();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM daily_runs WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM setup_bests WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM ranked_runs WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM profile_shares WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM removed_bests WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM race_flags WHERE user_id = ?").bind(user.id),
    ...forgetFriendData(env.DB, user.id, true),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM identities WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
  ]);
  await forgetPublicProfile(request, user.username);
  await Promise.all(boards.map((setup) => forgetSetup(request, setup)));
  return json({ ok: true }, 200, clearSession());
}

export async function logout(request: Request, env: Env): Promise<Response> {
  const token = sessionToken(request);
  if (token)
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(await sha256(token))
      .run();
  return json({ ok: true }, 200, clearSession());
}
