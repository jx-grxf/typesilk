import {
  FRIEND_CODE_LENGTH,
  type Friend,
  type FriendCard,
  type FriendRequest,
  type FriendsView,
  MAX_FRIENDS,
  MAX_OUTGOING_REQUESTS,
  previousDay,
  sharedStreak,
} from "../src/friends-data";
import { levelOf, type Profile } from "../src/profile";
import { CODE_ALPHABET } from "../src/race-protocol";
import type { SessionUser } from "./auth";
import { type Env, fail, json } from "./http";
import { publicStats } from "./public";
import { parseBody, usernameBody } from "./schemas";
import { tellHubs } from "./user-hub";

// Friendships are mutual: a request, then an accept. The invite link skips the request, because
// sharing it was the owner's yes. Lookups take an exact username only, so names can't be listed.

type Person = { id: string; username: string; display_name: string | null };
type RequestRow = { created_at: number; declined_at: number | null; withdrawn_at: number | null };

const USERNAME = /^[a-z0-9_-]{3,20}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// a declined sender sees the request as pending for this long and can't send it again
const DECLINE_HOLD_MS = 30 * 86_400_000;
// shared streaks are counted from this many days; a longer one is read in full for that pair
const STREAK_WINDOW = 62;
// a friend without a card gets one computed on the spot, at most this many per list
const CARD_FILLS = 20;
const LIST_REQUESTS = 100;
// the days of a share are written on every sync, but only the recent ones can be new
const RECENT_DAYS = 8;

export const cardOf = (profile: Profile): FriendCard => ({
  level: levelOf(profile.xp),
  streakDays: profile.streakDays,
  lastDay: profile.lastDay,
  words: Math.round(profile.totalChars / 5),
});

/** The statements that keep an account's card and days current after a profile sync. */
export function syncFriendData(
  db: D1Database,
  userId: string,
  merged: Profile,
  now = Date.now(),
): D1PreparedStatement[] {
  const card = cardOf(merged);
  const since = new Date(now - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
  const days = Object.keys(merged.days).filter((day) => DAY.test(day) && day >= since);
  return [
    db
      .prepare(
        `INSERT INTO profile_cards (user_id, level, streak_days, last_day, words, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET level = excluded.level, streak_days = excluded.streak_days,
           last_day = excluded.last_day, words = excluded.words, updated_at = excluded.updated_at`,
      )
      .bind(userId, card.level, card.streakDays, card.lastDay, card.words, now),
    ...days.map((day) => db.prepare("INSERT OR IGNORE INTO user_days (user_id, day) VALUES (?, ?)").bind(userId, day)),
  ];
}

/** Every row the friend features keep about an account, for deleting it or resetting its stats. */
export function forgetFriendData(db: D1Database, userId: string, everything: boolean): D1PreparedStatement[] {
  const stats = [
    db.prepare("DELETE FROM user_days WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM profile_cards WHERE user_id = ?").bind(userId),
  ];
  if (!everything) return stats;
  return [
    ...stats,
    db.prepare("DELETE FROM friends WHERE user_id = ? OR friend_id = ?").bind(userId, userId),
    db.prepare("DELETE FROM friend_requests WHERE from_id = ? OR to_id = ?").bind(userId, userId),
  ];
}

export function newFriendCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(FRIEND_CODE_LENGTH));
  return [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
}

async function personNamed(db: D1Database, name: unknown): Promise<Person | null> {
  const username = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!USERNAME.test(username)) return null;
  return db
    .prepare("SELECT id, username, display_name FROM users WHERE username = ? AND banned_at IS NULL")
    .bind(username)
    .first<Person>();
}

async function personWithCode(db: D1Database, code: string): Promise<Person | null> {
  return db
    .prepare(
      "SELECT id, username, display_name FROM users WHERE friend_code = ? AND banned_at IS NULL AND username IS NOT NULL",
    )
    .bind(code)
    .first<Person>();
}

export async function areFriends(db: D1Database, a: string, b: string): Promise<boolean> {
  return (
    (await db.prepare("SELECT 1 AS yes FROM friends WHERE user_id = ? AND friend_id = ?").bind(a, b).first()) !== null
  );
}

async function friendCount(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM friends WHERE user_id = ?")
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

const requestRow = (db: D1Database, from: string, to: string): Promise<RequestRow | null> =>
  db
    .prepare("SELECT created_at, declined_at, withdrawn_at FROM friend_requests WHERE from_id = ? AND to_id = ?")
    .bind(from, to)
    .first<RequestRow>();

/** Makes two accounts friends and clears whatever requests stood between them. */
async function befriend(env: Env, a: string, b: string): Promise<Response> {
  const db = env.DB;
  const [mine, theirs] = await Promise.all([friendCount(db, a), friendCount(db, b)]);
  if (mine >= MAX_FRIENDS || theirs >= MAX_FRIENDS) return fail("limit", 409);
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(a, b, now),
    db.prepare("INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?)").bind(b, a, now),
    db
      .prepare("DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)")
      .bind(a, b, b, a),
  ]);
  await tellHubs(env, [a, b], "/refresh");
  return json({ status: "friends" });
}

// a request still standing is the sender's yes; a declined one is not, however long ago it was sent
const standing = (row: RequestRow | null): boolean => row !== null && row.declined_at === null;

/** POST /api/friends/requests with { username }. Asking someone whose own request still stands is a yes. */
export async function requestFriend(request: Request, env: Env, user: SessionUser): Promise<Response> {
  const parsed = await parseBody(request, usernameBody);
  if (!parsed.ok) return parsed.response;
  if (!user.username) return fail("username_required", 409);
  const db = env.DB;
  const target = await personNamed(db, parsed.data.username);
  if (!target) return fail("not_found", 404);
  if (target.id === user.id) return fail("self", 400);
  if (await areFriends(db, user.id, target.id)) return fail("already_friends", 409);
  const [incoming, outgoing] = await Promise.all([
    requestRow(db, target.id, user.id),
    requestRow(db, user.id, target.id),
  ]);
  if (standing(incoming)) return befriend(env, user.id, target.id);
  const now = Date.now();
  if (outgoing) {
    if (outgoing.declined_at !== null && now - outgoing.declined_at > DECLINE_HOLD_MS) {
      await db
        .prepare(
          "UPDATE friend_requests SET created_at = ?, declined_at = NULL, withdrawn_at = NULL WHERE from_id = ? AND to_id = ?",
        )
        .bind(now, user.id, target.id)
        .run();
    } else if (outgoing.withdrawn_at !== null) {
      await db
        .prepare("UPDATE friend_requests SET withdrawn_at = NULL WHERE from_id = ? AND to_id = ?")
        .bind(user.id, target.id)
        .run();
    }
    await tellHubs(env, [target.id], "/requests");
    return json({ status: "pending" });
  }
  const [open, friends] = await Promise.all([
    db
      .prepare("SELECT COUNT(*) AS n FROM friend_requests WHERE from_id = ? AND declined_at IS NULL")
      .bind(user.id)
      .first<{ n: number }>(),
    friendCount(db, user.id),
  ]);
  if ((open?.n ?? 0) >= MAX_OUTGOING_REQUESTS || friends >= MAX_FRIENDS) return fail("limit", 409);
  // the other side's old declined request has done its job once you ask them yourself
  await db.batch([
    db.prepare("DELETE FROM friend_requests WHERE from_id = ? AND to_id = ?").bind(target.id, user.id),
    db
      .prepare("INSERT INTO friend_requests (from_id, to_id, created_at) VALUES (?, ?, ?)")
      .bind(user.id, target.id, now),
  ]);
  await tellHubs(env, [target.id], "/requests");
  return json({ status: "pending" });
}

/** POST /api/friends/requests/:username/accept or /decline, for a request someone sent you. */
export async function answerRequest(env: Env, user: SessionUser, name: string, accept: boolean): Promise<Response> {
  const db = env.DB;
  const from = await personNamed(db, name);
  const row = from ? await requestRow(db, from.id, user.id) : null;
  if (!from || !standing(row)) return fail("not_found", 404);
  if (accept) return befriend(env, user.id, from.id);
  await db
    .prepare("UPDATE friend_requests SET declined_at = ? WHERE from_id = ? AND to_id = ?")
    .bind(Date.now(), from.id, user.id)
    .run();
  await tellHubs(env, [user.id], "/requests");
  return json({ status: "declined" });
}

/**
 * DELETE /api/friends/requests/:username takes back a request you sent. A declined one only leaves
 * your list and stays behind the scenes, so it can't be sent again at once.
 */
export async function withdrawRequest(env: Env, user: SessionUser, name: string): Promise<Response> {
  const to = await personNamed(env.DB, name);
  if (to) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM friend_requests WHERE from_id = ? AND to_id = ? AND declined_at IS NULL").bind(
        user.id,
        to.id,
      ),
      env.DB.prepare("UPDATE friend_requests SET withdrawn_at = ? WHERE from_id = ? AND to_id = ?").bind(
        Date.now(),
        user.id,
        to.id,
      ),
    ]);
    await tellHubs(env, [to.id], "/requests");
  }
  return json({ status: "none" });
}

/**
 * DELETE /api/friends/:username ends a friendship for both, record included. Your invite link is
 * replaced as well: the old one would bring the person you just removed straight back.
 */
export async function unfriend(env: Env, user: SessionUser, name: string): Promise<Response> {
  const other = await personNamed(env.DB, name);
  if (!other || !(await areFriends(env.DB, user.id, other.id))) return json({ status: "none" });
  await env.DB.prepare("DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)")
    .bind(user.id, other.id, other.id, user.id)
    .run();
  await tellHubs(env, [user.id, other.id], "/refresh");
  return json({ status: "none", code: await replaceCode(env.DB, user.id) });
}

/** Gives the account a fresh invite code, which ends the old link. */
async function replaceCode(db: D1Database, userId: string): Promise<string> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = newFriendCode();
    try {
      await db.prepare("UPDATE users SET friend_code = ? WHERE id = ?").bind(code, userId).run();
      return code;
    } catch (error) {
      if (!String(error).includes("UNIQUE")) throw error;
    }
  }
  throw new Error("no free friend code");
}

/** POST /api/friends/code: a new invite link, for when the old one went somewhere it shouldn't. */
export async function resetCode(env: Env, user: SessionUser): Promise<Response> {
  if (!user.username) return fail("username_required", 409);
  return json({ code: await replaceCode(env.DB, user.id) });
}

/** GET /api/friends/code/:code: whose link this is, so the page can ask before adding. */
export async function readCode(env: Env, code: string): Promise<Response> {
  const owner = await personWithCode(env.DB, code);
  if (!owner) return fail("not_found", 404);
  const card = await env.DB.prepare("SELECT level FROM profile_cards WHERE user_id = ?")
    .bind(owner.id)
    .first<{ level: number }>();
  return json({ username: owner.username, displayName: owner.display_name, level: card?.level ?? null });
}

/** POST /api/friends/code/:code: becomes friends with the link's owner. */
export async function joinByCode(env: Env, user: SessionUser, code: string): Promise<Response> {
  if (!user.username) return fail("username_required", 409);
  const owner = await personWithCode(env.DB, code);
  if (!owner) return fail("not_found", 404);
  if (owner.id === user.id) return fail("self", 400);
  if (await areFriends(env.DB, user.id, owner.id)) return json({ status: "friends", username: owner.username });
  const response = await befriend(env, user.id, owner.id);
  return response.ok ? json({ status: "friends", username: owner.username }) : response;
}

/** The viewer's calendar day as the browser sent it, if it is close enough to the server's to be honest. */
export function viewerDay(value: string | null, now = Date.now()): string {
  const server = new Date(now).toISOString().slice(0, 10);
  if (!value || !DAY.test(value)) return server;
  const at = Date.parse(`${value}T12:00:00Z`);
  return Number.isFinite(at) && Math.abs(at - now) <= 36 * 3600_000 ? value : server;
}

type FriendRow = {
  id: string;
  username: string;
  display_name: string | null;
  created_at: number;
  wins: number;
  losses: number;
  level: number | null;
  streak_days: number | null;
  last_day: string | null;
  words: number | null;
};

async function fillCards(db: D1Database, rows: FriendRow[]): Promise<void> {
  const missing = rows.filter((row) => row.level === null).slice(0, CARD_FILLS);
  if (missing.length === 0) return;
  const cards = await Promise.all(missing.map(async (row) => cardOf(await publicStats(db, row.id))));
  const now = Date.now();
  await db.batch(
    missing.map((row, i) => {
      const card = cards[i]!;
      Object.assign(row, {
        level: card.level,
        streak_days: card.streakDays,
        last_day: card.lastDay,
        words: card.words,
      });
      return db
        .prepare(
          `INSERT OR IGNORE INTO profile_cards (user_id, level, streak_days, last_day, words, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(row.id, card.level, card.streakDays, card.lastDay, card.words, now);
    }),
  );
}

async function streaksFor(
  db: D1Database,
  userId: string,
  friendIds: string[],
  today: string,
): Promise<Map<string, number>> {
  const streaks = new Map<string, number>();
  if (friendIds.length === 0) return streaks;
  let from = today;
  for (let i = 0; i < STREAK_WINDOW; i++) from = previousDay(from);
  const { results } = await db
    .prepare(
      `SELECT user_id, day FROM user_days
       WHERE day >= ? AND (user_id = ? OR user_id IN (SELECT friend_id FROM friends WHERE user_id = ?))`,
    )
    .bind(from, userId, userId)
    .all<{ user_id: string; day: string }>();
  const days = new Map<string, Set<string>>();
  for (const { user_id, day } of results) {
    let set = days.get(user_id);
    if (!set) days.set(user_id, (set = new Set()));
    set.add(day);
  }
  const mine = days.get(userId) ?? new Set<string>();
  for (const id of friendIds) {
    let streak = sharedStreak(mine, days.get(id) ?? new Set(), today);
    if (streak >= STREAK_WINDOW) streak = await fullStreak(db, userId, id, today);
    streaks.set(id, streak);
  }
  return streaks;
}

async function fullStreak(db: D1Database, a: string, b: string, today: string): Promise<number> {
  const { results } = await db
    .prepare("SELECT user_id, day FROM user_days WHERE user_id IN (?, ?)")
    .bind(a, b)
    .all<{ user_id: string; day: string }>();
  const mine = new Set(results.filter((row) => row.user_id === a).map((row) => row.day));
  const theirs = new Set(results.filter((row) => row.user_id === b).map((row) => row.day));
  return sharedStreak(mine, theirs, today);
}

const asRequest = (row: { username: string; display_name: string | null; created_at: number }): FriendRequest => ({
  username: row.username,
  displayName: row.display_name,
  at: row.created_at,
});

/** GET /api/friends?today=YYYY-MM-DD: your friends, both kinds of open requests and your invite code. */
export async function readFriends(env: Env, user: SessionUser, url: URL): Promise<Response> {
  if (!user.username) return fail("username_required", 409);
  const db = env.DB;
  const today = viewerDay(url.searchParams.get("today"));
  const [{ results: rows }, { results: incoming }, { results: outgoing }, own] = await Promise.all([
    db
      .prepare(
        `SELECT users.id, users.username, users.display_name, friends.created_at, friends.wins, friends.losses,
                profile_cards.level, profile_cards.streak_days, profile_cards.last_day, profile_cards.words
         FROM friends JOIN users ON users.id = friends.friend_id
         LEFT JOIN profile_cards ON profile_cards.user_id = users.id
         WHERE friends.user_id = ? AND users.banned_at IS NULL AND users.username IS NOT NULL
         ORDER BY users.username`,
      )
      .bind(user.id)
      .all<FriendRow>(),
    db
      .prepare(
        `SELECT users.username, users.display_name, friend_requests.created_at
         FROM friend_requests JOIN users ON users.id = friend_requests.from_id
         WHERE friend_requests.to_id = ? AND friend_requests.declined_at IS NULL
           AND users.banned_at IS NULL AND users.username IS NOT NULL
         ORDER BY friend_requests.created_at DESC LIMIT ?`,
      )
      .bind(user.id, LIST_REQUESTS)
      .all<{ username: string; display_name: string | null; created_at: number }>(),
    db
      .prepare(
        `SELECT users.username, users.display_name, friend_requests.created_at
         FROM friend_requests JOIN users ON users.id = friend_requests.to_id
         WHERE friend_requests.from_id = ? AND friend_requests.withdrawn_at IS NULL
           AND users.banned_at IS NULL AND users.username IS NOT NULL
         ORDER BY friend_requests.created_at DESC LIMIT ?`,
      )
      .bind(user.id, LIST_REQUESTS)
      .all<{ username: string; display_name: string | null; created_at: number }>(),
    db.prepare("SELECT friend_code FROM users WHERE id = ?").bind(user.id).first<{ friend_code: string | null }>(),
  ]);
  const [code, streaks] = await Promise.all([
    own?.friend_code ? Promise.resolve(own.friend_code) : replaceCode(db, user.id),
    streaksFor(
      db,
      user.id,
      rows.map((row) => row.id),
      today,
    ),
    fillCards(db, rows),
  ]);
  const friends: Friend[] = rows.map((row) => ({
    username: row.username,
    displayName: row.display_name,
    since: row.created_at,
    card:
      row.level === null
        ? null
        : { level: row.level, streakDays: row.streak_days ?? 0, lastDay: row.last_day, words: row.words ?? 0 },
    wins: row.wins,
    losses: row.losses,
    streak: streaks.get(row.id) ?? 0,
  }));
  const view: FriendsView = { code, friends, incoming: incoming.map(asRequest), outgoing: outgoing.map(asRequest) };
  return json(view);
}

/** How many requests wait for an answer, for the badge in the top bar. */
export async function openRequests(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM friend_requests WHERE to_id = ? AND declined_at IS NULL")
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}
