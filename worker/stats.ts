import { type Env, json } from "./http";

// The public numbers at /stats and the badge rarity on profiles. Both are the same for everyone, so
// each sits in the edge cache and in the browser for a while and D1 sees one read per minute at most.

const STATS_SECONDS = 60;
const RARITY_SECONDS = 300;
const DAY_MS = 24 * 3600 * 1000;
const TOP_KEYS = 10;
// a key needs this many presses across everyone before its miss rate means anything
const MIN_KEY_PRESSES = 200;
/** Below this many synced profiles a share would point at single people. */
export const MIN_RARITY_PROFILES = 5;
const BADGE_ID = /^[a-z0-9-]{1,40}$/;
const LETTER = /^\p{L}$/u;

export const WPM_BUCKETS = ["<40", "40-59", "60-79", "80-99", "100-119", "120-139", "140+"] as const;

export type Highlight = {
  username: string;
  displayName: string;
  wpm: number;
  accuracy: number;
  mode: string;
  length: number;
  language: string;
  createdAt: number;
};

export type CommunityStats = {
  generatedAt: number;
  totals: {
    verifiedRuns: number;
    dailyRuns: number;
    rankedRuns: number;
    accounts: number;
    words: number;
    chars: number;
    activeToday: number;
  };
  fastest: { today: Highlight | null; allTime: Highlight | null };
  /** Mean and median words per minute over every verified run; null before the first. */
  speed: { average: number | null; median: number | null };
  distribution: { bucket: (typeof WPM_BUCKETS)[number]; runs: number }[];
  languages: { language: string; runs: number; average: number }[];
  missedKeys: { key: string; presses: number; missRate: number }[];
};

const NOT_BANNED = "users.banned_at IS NULL";
const SHOWN = `users.banned_at IS NULL AND users.username IS NOT NULL
  AND (users.timeout_until IS NULL OR users.timeout_until <= ?)`;

/** Every verified run with its speed and language: the dailies nobody flagged and the ranked runs. */
const VERIFIED_RUNS = `
  SELECT daily_runs.wpm AS wpm, daily_runs.language AS language FROM daily_runs
    JOIN users ON users.id = daily_runs.user_id WHERE daily_runs.flagged = 0 AND ${NOT_BANNED}
  UNION ALL
  SELECT ranked_runs.wpm, ranked_runs.language FROM ranked_runs
    JOIN users ON users.id = ranked_runs.user_id WHERE ${NOT_BANNED}`;

const RANKED_KEY = "ranked.mode || ':' || ranked.length || ':' || ranked.language || '::'";

/** The fastest run since `since` that anyone may see, from either kind of verified run. */
const FASTEST = (rankedTable: "ranked_runs" | "setup_bests") => `
  SELECT * FROM (
    SELECT users.username, users.display_name, ranked.wpm, ranked.accuracy, ranked.mode, ranked.length,
      ranked.language, ranked.created_at
    FROM ${rankedTable} AS ranked JOIN users ON users.id = ranked.user_id
    WHERE ranked.created_at >= ? AND ${SHOWN}
      AND NOT EXISTS (SELECT 1 FROM removed_bests WHERE removed_bests.user_id = ranked.user_id
        AND removed_bests.record_key = ${RANKED_KEY} AND removed_bests.wpm <= ranked.wpm)
    UNION ALL
    SELECT users.username, users.display_name, daily_runs.wpm, daily_runs.accuracy, 'daily', daily_runs.daily,
      daily_runs.language, daily_runs.created_at
    FROM daily_runs JOIN users ON users.id = daily_runs.user_id
    WHERE daily_runs.created_at >= ? AND daily_runs.flagged = 0 AND ${SHOWN}
  ) ORDER BY wpm DESC, accuracy DESC, created_at ASC LIMIT 1`;

type HighlightRow = {
  username: string;
  display_name: string | null;
  wpm: number;
  accuracy: number;
  mode: string;
  length: number;
  language: string;
  created_at: number;
};

const highlight = (row: HighlightRow | undefined): Highlight | null =>
  row
    ? {
        username: row.username,
        displayName: row.display_name ?? row.username,
        wpm: row.wpm,
        accuracy: row.accuracy,
        mode: row.mode,
        length: row.length,
        language: row.language,
        createdAt: row.created_at,
      }
    : null;

const count = (result: D1Result | undefined, column = "n"): number =>
  Number((result?.results[0] as Record<string, unknown> | undefined)?.[column] ?? 0);

/** Missed presses over all presses per letter, the letters with enough presses to say anything, worst first. */
export function missedKeys(rows: { key: string; hits: number; misses: number }[]): CommunityStats["missedKeys"] {
  return rows
    .filter((row) => LETTER.test(row.key))
    .map((row) => ({ key: row.key, presses: row.hits + row.misses, misses: row.misses }))
    .filter((row) => row.presses >= MIN_KEY_PRESSES)
    .map((row) => ({
      key: row.key,
      presses: row.presses,
      missRate: Math.round((row.misses / row.presses) * 1000) / 10,
    }))
    .sort((a, b) => b.missRate - a.missRate || b.presses - a.presses)
    .slice(0, TOP_KEYS);
}

export async function loadStats(env: Env, now = Date.now()): Promise<CommunityStats> {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const [
    daily,
    ranked,
    accounts,
    profileChars,
    rankedChars,
    dailyChars,
    active,
    fastToday,
    fastEver,
    buckets,
    languages,
    keys,
    speed,
  ] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM daily_runs JOIN users ON users.id = daily_runs.user_id
         WHERE daily_runs.flagged = 0 AND ${NOT_BANNED}`,
    ),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM ranked_runs JOIN users ON users.id = ranked_runs.user_id WHERE ${NOT_BANNED}`,
    ),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE ${NOT_BANNED}`),
    // a synced profile already holds every run its owner made, verified or not
    env.DB.prepare(
      `SELECT COALESCE(SUM(MAX(0, COALESCE(json_extract(profile_shares.data, '$.totalChars'), 0))), 0) AS n
         FROM profile_shares JOIN users ON users.id = profile_shares.user_id WHERE ${NOT_BANNED}`,
    ),
    // so verified runs only add what accounts without a synced profile typed
    env.DB.prepare(
      `SELECT COALESCE(SUM(ranked_runs.chars), 0) AS n FROM ranked_runs JOIN users ON users.id = ranked_runs.user_id
         WHERE ${NOT_BANNED} AND NOT EXISTS (SELECT 1 FROM profile_shares WHERE profile_shares.user_id = ranked_runs.user_id)`,
    ),
    env.DB.prepare(
      `SELECT COALESCE(SUM(daily_runs.wpm * 5 * daily_runs.duration_ms / 60000.0), 0) AS n
         FROM daily_runs JOIN users ON users.id = daily_runs.user_id
         WHERE daily_runs.flagged = 0 AND ${NOT_BANNED}
           AND NOT EXISTS (SELECT 1 FROM profile_shares WHERE profile_shares.user_id = daily_runs.user_id)`,
    ),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM (
           SELECT user_id FROM daily_runs WHERE created_at > ?
           UNION SELECT user_id FROM ranked_runs WHERE created_at > ?
           UNION SELECT user_id FROM profile_shares WHERE updated_at > ?
         ) AS recent JOIN users ON users.id = recent.user_id WHERE ${NOT_BANNED}`,
    ).bind(now - DAY_MS, now - DAY_MS, now - DAY_MS),
    env.DB.prepare(FASTEST("ranked_runs")).bind(today, now, today, now),
    env.DB.prepare(FASTEST("setup_bests")).bind(0, now, 0, now),
    env.DB.prepare(
      `SELECT CASE WHEN wpm < 40 THEN 0 WHEN wpm >= 140 THEN 6 ELSE CAST((wpm - 40) / 20 AS INTEGER) + 1 END AS bucket,
           COUNT(*) AS runs
         FROM (${VERIFIED_RUNS}) GROUP BY bucket`,
    ),
    env.DB.prepare(
      `SELECT language, COUNT(*) AS runs, AVG(wpm) AS average FROM (${VERIFIED_RUNS})
         GROUP BY language ORDER BY runs DESC, language`,
    ),
    env.DB.prepare(
      `SELECT letter.key AS key, SUM(COALESCE(json_extract(letter.value, '$.hits'), 0)) AS hits,
           SUM(COALESCE(json_extract(letter.value, '$.misses'), 0)) AS misses
         FROM profile_shares JOIN users ON users.id = profile_shares.user_id,
           json_each(profile_shares.data, '$.keys') AS letter
         WHERE ${NOT_BANNED} GROUP BY letter.key`,
    ),
    // the median sits between the middle two runs of an even count
    env.DB.prepare(
      `SELECT (SELECT AVG(wpm) FROM (${VERIFIED_RUNS})) AS average,
         (SELECT AVG(wpm) FROM (
            SELECT wpm, ROW_NUMBER() OVER (ORDER BY wpm) AS place, COUNT(*) OVER () AS total FROM (${VERIFIED_RUNS})
          ) WHERE place IN ((total + 1) / 2, (total + 2) / 2)) AS median`,
    ),
  ]);
  const speedRow = speed!.results[0] as { average: number | null; median: number | null } | undefined;
  const oneDecimal = (value: number | null | undefined): number | null =>
    typeof value === "number" ? Math.round(value * 10) / 10 : null;

  const dailyRuns = count(daily);
  const rankedRuns = count(ranked);
  const chars = Math.round(count(profileChars) + count(rankedChars) + count(dailyChars));
  const byBucket = new Map(
    (buckets!.results as { bucket: number; runs: number }[]).map((row) => [row.bucket, row.runs]),
  );
  return {
    generatedAt: now,
    totals: {
      verifiedRuns: dailyRuns + rankedRuns,
      dailyRuns,
      rankedRuns,
      accounts: count(accounts),
      words: Math.round(chars / 5),
      chars,
      activeToday: count(active),
    },
    fastest: {
      today: highlight(fastToday!.results[0] as HighlightRow | undefined),
      allTime: highlight(fastEver!.results[0] as HighlightRow | undefined),
    },
    speed: { average: oneDecimal(speedRow?.average), median: oneDecimal(speedRow?.median) },
    distribution: WPM_BUCKETS.map((bucket, index) => ({ bucket, runs: byBucket.get(index) ?? 0 })),
    languages: (languages!.results as { language: string; runs: number; average: number }[]).map((row) => ({
      language: row.language,
      runs: row.runs,
      average: oneDecimal(row.average) ?? 0,
    })),
    missedKeys: missedKeys(keys!.results as { key: string; hits: number; misses: number }[]),
  };
}

export type BadgeRarity = { totalProfiles: number; rarity: Record<string, number> };

/** Share of synced profiles holding each badge, in percent to one decimal. Empty while there are too few. */
export async function loadBadgeRarity(env: Env): Promise<BadgeRarity> {
  const [total, holders] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COUNT(DISTINCT profile_shares.user_id) AS n FROM profile_shares
       JOIN users ON users.id = profile_shares.user_id WHERE ${NOT_BANNED}`,
    ),
    env.DB.prepare(
      `SELECT badge.key AS id, COUNT(DISTINCT profile_shares.user_id) AS holders
       FROM profile_shares JOIN users ON users.id = profile_shares.user_id,
         json_each(profile_shares.data, '$.badges') AS badge
       WHERE ${NOT_BANNED} GROUP BY badge.key`,
    ),
  ]);
  const totalProfiles = count(total);
  const rarity: Record<string, number> = {};
  if (totalProfiles >= MIN_RARITY_PROFILES) {
    for (const row of holders!.results as { id: string; holders: number }[]) {
      if (BADGE_ID.test(row.id)) rarity[row.id] = Math.round((row.holders / totalProfiles) * 1000) / 10;
    }
  }
  return { totalProfiles, rarity };
}

async function cachedJson(
  request: Request,
  path: string,
  seconds: number,
  load: () => Promise<unknown>,
): Promise<Response> {
  const headers = { "Cache-Control": `public, max-age=${seconds}` };
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  const key = new Request(new URL(path, request.url));
  const hit = await cache?.match(key);
  if (hit) return json(await hit.json(), 200, headers);
  const body = await load();
  await cache?.put(key, new Response(JSON.stringify(body), { headers }));
  return json(body, 200, headers);
}

/** GET /api/stats */
export const readStats = (request: Request, env: Env): Promise<Response> =>
  cachedJson(request, "/api/stats", STATS_SECONDS, () => loadStats(env));

/** GET /api/badges/rarity */
export const readBadgeRarity = (request: Request, env: Env): Promise<Response> =>
  cachedJson(request, "/api/badges/rarity", RARITY_SECONDS, () => loadBadgeRarity(env));
