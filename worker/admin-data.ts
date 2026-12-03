import { isRankedSetup, type RankedSetup, setupRecordKey } from "../src/ranked";
import type { SessionUser } from "./auth";
import { type Env, fail, json, sameId } from "./http";
import { forgetSetup } from "./leaderboard";
import type { RemovedBest } from "./profile-limits";
import { forgetPublicProfile, publicStats, shownStats } from "./public";
import { removeFromRace } from "./race";
import type { RoomPlayer } from "./race-registry";
import { check, dailyFlagBody, kickBody, removeBestBody, timeoutBody } from "./schemas";

export type AdminAction = (request: Request, env: Env, admin: SessionUser, body: unknown) => Promise<Response>;

const HOUR_MS = 3600_000;
const LIST = 200;
const PUBLIC_PROFILES = 50;
const BESTS_SHOWN = 8;

async function log(
  env: Env,
  admin: SessionUser,
  action: string,
  target: string,
  detail: Record<string, unknown>,
): Promise<void> {
  await env.DB.prepare("INSERT INTO admin_log (at, admin_id, action, target, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(Date.now(), admin.id, action, target, JSON.stringify(detail))
    .run();
}

type RoomRow = {
  code: string;
  phase: string;
  round: number;
  players: string;
  created_at: number;
  updated_at: number;
  expires_at: number;
};

type Owner = { id: string; username: string; display_name: string | null };

// the newest public profiles; the same subquery picks their shares and removed bests, so it is one round trip
const PUBLIC_OWNERS =
  "SELECT id FROM users WHERE public_profile = 1 AND username IS NOT NULL ORDER BY created_at DESC LIMIT ?";

function publicProfiles(
  owners: Owner[],
  shares: { user_id: string; data: string }[],
  removed: (RemovedBest & { user_id: string })[],
): unknown[] {
  return owners.map((owner) => {
    const stats = shownStats(
      shares.filter((share) => share.user_id === owner.id).map((share) => share.data),
      removed.filter((entry) => entry.user_id === owner.id),
    );
    const bests = Object.entries(stats.bests)
      .map(([key, best]) => ({ key, wpm: best.wpm, accuracy: best.accuracy }))
      .sort((a, b) => b.wpm - a.wpm)
      .slice(0, BESTS_SHOWN);
    return { id: owner.id, username: owner.username, displayName: owner.display_name, tests: stats.tests, bests };
  });
}

/** GET /api/admin/overview: live rooms, accounts, dailies, public profiles, flags, timeouts and the log. */
export async function readOverview(env: Env): Promise<Response> {
  const now = Date.now();
  const [
    rooms,
    users,
    dailies,
    flaggedDailies,
    raceFlags,
    deviceTimeouts,
    removed,
    history,
    owners,
    shares,
    ownersRemoved,
  ] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM race_rooms WHERE expires_at > ? ORDER BY updated_at DESC LIMIT ?").bind(now, LIST),
    env.DB.prepare(
      `SELECT users.id, users.username, users.display_name, users.created_at, users.timeout_until, users.banned_at, users.public_profile,
         (SELECT group_concat(provider, ', ') FROM identities WHERE identities.user_id = users.id) AS providers,
         (SELECT COUNT(*) FROM daily_runs WHERE daily_runs.user_id = users.id) AS dailies
       FROM users ORDER BY COALESCE(users.timeout_until > ?, 0) DESC, users.created_at DESC LIMIT ?`,
    ).bind(now, LIST),
    env.DB.prepare(
      `SELECT daily_runs.user_id, users.username, daily_runs.daily, daily_runs.language, daily_runs.wpm, daily_runs.accuracy,
         daily_runs.duration_ms, daily_runs.flagged, daily_runs.created_at
       FROM daily_runs LEFT JOIN users ON users.id = daily_runs.user_id ORDER BY daily_runs.created_at DESC LIMIT ?`,
    ).bind(LIST),
    env.DB.prepare(
      `SELECT daily_runs.user_id, users.username, daily_runs.daily, daily_runs.language, daily_runs.wpm, daily_runs.accuracy,
         daily_runs.duration_ms, daily_runs.flagged, daily_runs.created_at
       FROM daily_runs LEFT JOIN users ON users.id = daily_runs.user_id WHERE daily_runs.flagged = 1
       ORDER BY daily_runs.created_at DESC LIMIT ?`,
    ).bind(LIST),
    env.DB.prepare("SELECT * FROM race_flags ORDER BY created_at DESC LIMIT ?").bind(LIST),
    env.DB.prepare("SELECT device_hash, until, created_at FROM device_timeouts WHERE until > ? ORDER BY until").bind(
      now,
    ),
    env.DB.prepare(
      `SELECT removed_bests.user_id, users.username, removed_bests.record_key, removed_bests.wpm, removed_bests.removed_at
       FROM removed_bests LEFT JOIN users ON users.id = removed_bests.user_id ORDER BY removed_at DESC LIMIT ?`,
    ).bind(LIST),
    env.DB.prepare("SELECT id, at, admin_id, action, target, detail FROM admin_log ORDER BY id DESC LIMIT ?").bind(
      LIST,
    ),
    env.DB.prepare(
      `SELECT id, username, display_name FROM users WHERE id IN (${PUBLIC_OWNERS}) ORDER BY created_at DESC`,
    ).bind(PUBLIC_PROFILES),
    env.DB.prepare(`SELECT user_id, data FROM profile_shares WHERE user_id IN (${PUBLIC_OWNERS})`).bind(
      PUBLIC_PROFILES,
    ),
    env.DB.prepare(`SELECT user_id, record_key, wpm FROM removed_bests WHERE user_id IN (${PUBLIC_OWNERS})`).bind(
      PUBLIC_PROFILES,
    ),
  ]);
  const liveRooms = (rooms!.results as RoomRow[]).map((row) => ({
    code: row.code,
    phase: row.phase,
    round: row.round,
    players: JSON.parse(row.players) as RoomPlayer[],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
  return json({
    now,
    rooms: liveRooms,
    users: users!.results,
    dailies: dailies!.results,
    flaggedDailies: flaggedDailies!.results,
    raceFlags: raceFlags!.results,
    deviceTimeouts: deviceTimeouts!.results,
    removedBests: removed!.results,
    profiles: publicProfiles(
      owners!.results as Owner[],
      shares!.results as { user_id: string; data: string }[],
      ownersRemoved!.results as (RemovedBest & { user_id: string })[],
    ),
    log: history!.results,
  });
}

/** POST /api/admin/timeout with { kind: "user" | "device", target, hours: 0 | 1 | 24 }. Zero lifts it early. */
export const timeoutAction: AdminAction = async (_request, env, admin, body) => {
  const parsed = check(timeoutBody, body);
  if (!parsed.ok) return parsed.response;
  const { kind, target, hours } = parsed.data;
  const now = Date.now();
  const until = hours === 0 ? null : now + hours * HOUR_MS;
  if (kind === "user") {
    // the gate would lock its own owner out for the length of the timeout
    if (await sameId(target, admin.id)) return fail("not_allowed", 409);
    const result = await env.DB.prepare("UPDATE users SET timeout_until = ? WHERE id = ?").bind(until, target).run();
    if (!result.meta.changes) return fail("not_found", 404);
  } else {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM device_timeouts WHERE until <= ?").bind(now),
      until === null
        ? env.DB.prepare("DELETE FROM device_timeouts WHERE device_hash = ?").bind(target)
        : env.DB.prepare(
            `INSERT INTO device_timeouts (device_hash, until, created_at) VALUES (?, ?, ?)
           ON CONFLICT (device_hash) DO UPDATE SET until = excluded.until`,
          ).bind(target, until, now),
    ]);
  }
  await log(env, admin, hours === 0 ? "lift_timeout" : "timeout", `${kind}:${target}`, { hours });
  return json({ ok: true, until });
};

/** POST /api/admin/kick with { code, player }. */
export const kickAction: AdminAction = async (_request, env, admin, body) => {
  const parsed = check(kickBody, body);
  if (!parsed.ok) return parsed.response;
  const { code, player } = parsed.data;
  if (!(await removeFromRace(env, code, player))) return fail("not_found", 404);
  await log(env, admin, "kick", `race:${code}`, { player });
  return json({ ok: true });
};

/** POST /api/admin/daily-flag with { user, daily, language, flagged }. */
export const dailyFlagAction: AdminAction = async (request, env, admin, body) => {
  const parsed = check(dailyFlagBody, body);
  if (!parsed.ok) return parsed.response;
  const { user, daily, language, flagged } = parsed.data;
  const result = await env.DB.prepare(
    "UPDATE daily_runs SET flagged = ? WHERE user_id = ? AND daily = ? AND language = ?",
  )
    .bind(flagged ? 1 : 0, user, daily, language)
    .run();
  if (!result.meta.changes) return fail("not_found", 404);
  // the board sits in the edge cache for half a minute; this makes the change show at once
  if (typeof caches !== "undefined")
    await caches.default.delete(new Request(new URL(`/api/daily/${daily}/${language}`, request.url)));
  await log(env, admin, flagged ? "flag_daily" : "unflag_daily", `user:${user}`, { daily, language });
  return json({ ok: true });
};

/** POST /api/admin/remove-best with { user, key }: the public best for that setup goes, at its speed and above. */
export const removeBestAction: AdminAction = async (request, env, admin, body) => {
  const parsed = check(removeBestBody, body);
  if (!parsed.ok) return parsed.response;
  const { user, key } = parsed.data;
  const owner = await env.DB.prepare("SELECT username FROM users WHERE id = ?")
    .bind(user)
    .first<{ username: string | null }>();
  const bests = owner ? (await publicStats(env.DB, user)).bests : {};
  // a plain object answers "constructor" too, and that would be no best at all
  const synced = Object.hasOwn(bests, key) ? bests[key] : undefined;
  const setup = rankedSetupOf(key);
  const ranked = setup ? await rankedBest(env.DB, user, setup) : null;
  // the synced best decides, as it always has; the board's runs at that speed and above go with it
  const wpm = synced?.wpm ?? ranked?.wpm;
  if (!owner || wpm === undefined) return fail("not_found", 404);
  const statements = [
    env.DB.prepare(
      `INSERT INTO removed_bests (user_id, record_key, wpm, removed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, record_key) DO UPDATE SET wpm = MIN(removed_bests.wpm, excluded.wpm), removed_at = excluded.removed_at`,
    ).bind(user, key, wpm, Date.now()),
  ];
  if (setup) statements.push(...dropRankedFrom(env.DB, user, setup, wpm));
  await env.DB.batch(statements);
  await forgetPublicProfile(request, owner.username);
  if (setup) await forgetSetup(request, setup);
  await log(env, admin, "remove_best", `user:${user}`, { key, wpm });
  return json({ ok: true });
};

/** The ranked setup a record key names, like "time:30:english::", or null for any other setup. */
function rankedSetupOf(key: string): RankedSetup | null {
  const [mode, length, language] = key.split(":");
  const setup = { mode, length: Number(length), language } as RankedSetup;
  return isRankedSetup(setup.mode, setup.length, setup.language) && setupRecordKey(setup) === key ? setup : null;
}

function rankedBest(db: D1Database, user: string, setup: RankedSetup): Promise<{ wpm: number } | null> {
  return db
    .prepare("SELECT wpm FROM setup_bests WHERE user_id = ? AND mode = ? AND length = ? AND language = ?")
    .bind(user, setup.mode, setup.length, setup.language)
    .first<{ wpm: number }>();
}

/** Deletes the verified runs at `wpm` and above, then falls back to the fastest run left below it. */
function dropRankedFrom(db: D1Database, user: string, setup: RankedSetup, wpm: number): D1PreparedStatement[] {
  const where = "user_id = ? AND mode = ? AND length = ? AND language = ?";
  const args = [user, setup.mode, setup.length, setup.language] as const;
  return [
    db.prepare(`DELETE FROM ranked_runs WHERE ${where} AND wpm >= ?`).bind(...args, wpm),
    db.prepare(`DELETE FROM setup_bests WHERE ${where}`).bind(...args),
    db
      .prepare(
        `INSERT INTO setup_bests (user_id, mode, length, language, run_id, wpm, raw_wpm, accuracy, created_at)
         SELECT user_id, mode, length, language, id, wpm, raw_wpm, accuracy, created_at FROM ranked_runs
         WHERE ${where} ORDER BY wpm DESC, created_at ASC LIMIT 1`,
      )
      .bind(...args),
  ];
}
